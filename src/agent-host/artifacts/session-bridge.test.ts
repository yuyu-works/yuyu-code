// An agent that speaks only stdio reaches its session's own tools through the bridge: the token,
// the tools and the limits are those of HTTP, and it all ends with the session's token.

import { once } from 'node:events'
import net from 'node:net'
import type { Duplex } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  ToolListChangedNotificationSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js'
import { afterEach, expect, it, vi } from 'vitest'
import { BRIDGE_ENV } from '../marketplace/servers'
import { SLOW_CALL_MS } from '../mcp-router/session-line'
import { LineTransport } from '../mcp-router/transports'
import { SERVICE_BRIDGE_NAME, SERVICE_NAME } from '../service-name'
import { ArtifactService, type AgentProcess, type ArtifactServiceDeps } from './service'

const TERMINAL_KEY = 'terminal-key-0123456789'

const services: ArtifactService[] = []
const sockets: net.Socket[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const socket of sockets.splice(0)) socket.destroy()
  await Promise.all(services.splice(0).map((service) => service.stop()))
})

it('reserves the session bridge name and keeps the token out of its arguments', async () => {
  const service = await start()
  const [entry] = service.servers('s', '/repo', 'all', false, true, false, false, '/cli')
  expect(entry?.type).toBe('stdio')
  if (entry?.type !== 'stdio') throw new Error('Expected a stdio bridge')
  expect(entry.args).toEqual(['mcp', 'connect', SERVICE_BRIDGE_NAME])
  const access = service.bridgeAccess('s')
  expect(access).not.toBeNull()
  expect(entry.env).toContainEqual({ name: BRIDGE_ENV.token, value: access!.token })
  expect(entry.env).toContainEqual({ name: BRIDGE_ENV.url, value: access!.origin })
})

async function start(overrides: Partial<ArtifactServiceDeps> = {}): Promise<ArtifactService> {
  const session = (id: string) => ({
    id,
    title: id,
    agentId: 'doubao',
    status: 'ready',
    updatedAt: 1,
    createdAt: 1,
    parentId: null,
    startedBy: null,
    archived: false,
    projectPath: '/repo',
    origin: 'user',
  })
  const deps = {
    appVersion: '1.0.0',
    log: () => {},
    plan: {},
    report: {},
    sessions: {
      info: session,
      lastReply: async () => null,
      mode: async () => null,
      choices: async () => ({ model: null, effort: null }),
      work: () => [],
      agentName: () => 'Doubao CLI',
      agentLabel: () => 'Doubao CLI',
      name: (id: string) => id,
    },
    ...overrides,
  } as unknown as ArtifactServiceDeps
  const service = new ArtifactService(deps)
  services.push(service)
  await service.start()
  return service
}

/** An agent's process that keeps the sessions it opened until it exits. */
function agentProcess(): { keeper: AgentProcess; exit: () => void } {
  let exit!: () => void
  const closed = new Promise<void>((resolve) => (exit = resolve))
  return { keeper: { closed }, exit }
}

/** The token a session's bridge is started with, as it opens in the process of `keeper` if given. */
function tokenOf(service: ArtifactService, sessionId: string, keeper?: AgentProcess): string {
  service.servers(sessionId, '/repo', 'all', false, true, false, false, keeper)
  return service.bridgeAccess(sessionId)!.token
}

/** What the bridge program sends first, and the answer's status and text. */
async function upgrade(
  service: ArtifactService,
  token: string,
  name = SERVICE_BRIDGE_NAME,
): Promise<{ status: number; text: string; socket: net.Socket }> {
  const port = service.listeningPort!
  // It may go on writing after the service ended its side, as a program that is not ours would.
  const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true })
  sockets.push(socket)
  socket.on('error', () => {})
  socket.write(
    [
      `GET /bridge/${encodeURIComponent(name)} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Connection: Upgrade',
      'Upgrade: kettu-mcp',
      `Authorization: Bearer ${token}`,
      '',
      '',
    ].join('\r\n'),
  )
  let text = ''
  while (!text.includes('\r\n\r\n')) text += String((await once(socket, 'data'))[0])
  return { status: Number(text.split(' ')[1]), text, socket }
}

async function connect(
  service: ArtifactService,
  sessionId: string,
  keeper?: AgentProcess,
): Promise<{ client: Client; socket: net.Socket; token: string; closed: Promise<unknown> }> {
  const token = tokenOf(service, sessionId, keeper)
  const { status, socket } = await upgrade(service, token)
  expect(status).toBe(101)
  const closed = new Promise((resolve) => socket.once('end', resolve).once('close', resolve))
  const client = new Client({ name: 'stdio-agent', version: '1' })
  await client.connect(new LineTransport(socket))
  return { client, socket, token, closed }
}

const whoami = async (client: Client): Promise<unknown> =>
  ((await client.callTool({ name: 'get_session', arguments: {} })) as CallToolResult)
    .structuredContent?.id

const toolNames = async (client: Client): Promise<string[]> =>
  (await client.listTools()).tools.map((tool) => tool.name)

/** A service whose `request_file_access` waits until the test answers it, and what it was asked. */
async function startSlow() {
  const runs: { sessionId: string; signal: AbortSignal; answer: (text: string) => void }[] = []
  const call = (
    { sessionId }: { sessionId: string },
    _name: string,
    _input: unknown,
    signal: AbortSignal,
  ): Promise<CallToolResult> =>
    new Promise((resolve) => {
      const answer = (text: string): void => resolve({ content: [{ type: 'text', text }] })
      runs.push({ sessionId, signal, answer })
    })
  const service = await start({ fileAccess: { call } as never })
  const ask = ({ client }: { client: Client }): Promise<CallToolResult> =>
    client.callTool({ name: 'request_file_access', arguments: {} }) as Promise<CallToolResult>
  return { ask, runs, service }
}

it('gives two sessions that call at once each its own identity, with the external server off', async () => {
  const service = await start()
  await service.configureExternal({ enabled: false, httpEnabled: false, port: 0 }, null)
  const [first, second] = await Promise.all([connect(service, 's1'), connect(service, 's2')])
  const ids = await Promise.all([first, second, first, second].map(({ client }) => whoami(client)))
  expect(ids).toEqual(['s1', 's2', 's1', 's2'])
  expect(service.hasSessionConnected('s1')).toBe(true)
})

it('refuses an unknown token, and one that reaches only the Marketplace', async () => {
  const service = await start()
  expect((await upgrade(service, 'not-a-token-of-ours')).status).toBe(401)
  const { token } = service.routerAccess('s1', '/repo', null)!
  expect((await upgrade(service, token)).status).toBe(403)
  expect(service.hasSessionConnected('s1')).toBeNull()
})

it('ends with its session, whose token then opens nothing', async () => {
  const service = await start()
  const [ending, other] = await Promise.all([connect(service, 's1'), connect(service, 's2')])
  service.revoke('s1')
  await ending.closed
  expect((await upgrade(service, ending.token)).status).toBe(401)
  expect(await whoami(other.client)).toBe('s2')
})

it('runs nothing a client still writes once the session ended', async () => {
  const call = vi.fn(async () => ({ content: [] }))
  const service = await start({ fileAccess: { call } as never })
  const { socket, closed } = await connect(service, 's1')
  service.revoke('s1')
  const params = { name: 'request_file_access', arguments: {} }
  socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params })}\n`)
  await closed
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(call).not.toHaveBeenCalled()
})

it('cancels what a bridge was waiting for when it goes away', async () => {
  const { ask, runs, service } = await startSlow()
  const bridge = await connect(service, 's1')
  ask(bridge).catch(() => {})
  await vi.waitFor(() => expect(runs).toHaveLength(1))
  expect(runs[0]!.signal.aborted).toBe(false)
  bridge.socket.destroy()
  await vi.waitFor(() => expect(runs[0]!.signal.aborted).toBe(true))
})

it('answers a slow call before its client gives up, each session with its own result', async () => {
  const { ask, runs, service } = await startSlow()
  const bridges = [await connect(service, 's1'), await connect(service, 's2')]
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const early = bridges.map(ask)
  await vi.waitFor(() => expect(runs).toHaveLength(2))
  await vi.advanceTimersByTimeAsync(SLOW_CALL_MS)
  for (const { isError } of await Promise.all(early)) expect(isError).toBe(true)
  const again = bridges.map(ask)
  for (const { answer, sessionId } of runs) answer(`for ${sessionId}`)
  expect(await Promise.all(again)).toEqual(
    ['s1', 's2'].map((id) => ({ content: [{ type: 'text', text: `for ${id}` }] })),
  )
  expect(runs).toHaveLength(2)
})

it('cancels what a session runs as the user stops its turn, and no other', async () => {
  const { ask, runs, service } = await startSlow()
  const bridges = [await connect(service, 's1'), await connect(service, 's2')]
  const [stopped, other] = bridges.map(ask)
  await vi.waitFor(() => expect(runs).toHaveLength(2))
  const signalOf = (id: string) => runs.find(({ sessionId }) => sessionId === id)!.signal
  // As a turn ends by itself, which leaves a call its agent still waits for.
  service.cancelCalls('s1', true)
  service.cancelCalls('s1')
  expect((await stopped)!.isError).toBe(true)
  await vi.waitFor(() => expect(signalOf('s1').aborted).toBe(true))
  expect(signalOf('s2').aborted).toBe(false)
  runs.find(({ sessionId }) => sessionId === 's2')!.answer('yes')
  expect((await other)!.isError).toBeUndefined()
})

it('refuses the calls of a session let go, and serves it again as the process opens it', async () => {
  const { ask, runs, service } = await startSlow()
  const { keeper } = agentProcess()
  const bridge = await connect(service, 's1', keeper)
  const running = ask(bridge)
  await vi.waitFor(() => expect(runs).toHaveLength(1))
  service.rest('s1')
  expect((await running).isError).toBe(true)
  await vi.waitFor(() => expect(runs[0]!.signal.aborted).toBe(true))
  expect(await toolNames(bridge.client)).toEqual([])
  expect((await ask(bridge)).isError).toBe(true)
  expect(runs).toHaveLength(1)
  const headers = { Authorization: `Bearer ${bridge.token}` }
  expect((await fetch(service.url!, { method: 'POST', headers, body: '{}' })).status).toBe(403)
  // Its Marketplace servers alone are back, as with Kettu's own tools turned off since.
  service.routerAccess('s1', '/repo', null, keeper)
  expect(await toolNames(bridge.client)).toEqual([])

  expect(tokenOf(service, 's1', keeper)).toBe(bridge.token)
  expect(await whoami(bridge.client)).toBe('s1')
})

it.each<[string, (service: ArtifactService, exit: () => void) => unknown]>([
  ['its process exits', (_service, exit) => exit()],
  ['it is deleted or goes on with another agent', (service) => service.revoke('s1')],
  ['it opens in another process', (service) => tokenOf(service, 's1', agentProcess().keeper)],
  ['it opens in one that keeps no session', (service) => tokenOf(service, 's1')],
  ['the service stops', (service) => service.stop()],
])('ends the token of a session let go once %s', async (_when, end) => {
  const service = await start()
  const { keeper, exit } = agentProcess()
  const { closed, token } = await connect(service, 's1', keeper)
  service.rest('s1')
  await end(service, exit)
  await closed
  if (service.listeningPort !== null) expect((await upgrade(service, token)).status).toBe(401)
})

it('ends the token of a session let go at once where its process does not keep it', async () => {
  const service = await start()
  const { closed, token } = await connect(service, 's1')
  service.rest('s1')
  await closed
  expect((await upgrade(service, token)).status).toBe(401)
})

it('keeps to the tools that are on and to what the session is for', async () => {
  let disabledTools = ['rename_session']
  const service = await start({
    builtinFilter: () => ({ disabledGroups: [], disabledTools }),
    workflow: {
      library: { suggest: true },
      isStep: (id: string) => id === 'step',
    } as unknown as ArtifactServiceDeps['workflow'],
  })
  const [plain, step] = await Promise.all([connect(service, 's1'), connect(service, 'step')])
  const names = await toolNames(plain.client)
  expect(names).toContain('get_session')
  expect(names).not.toContain('rename_session')
  expect(names).not.toContain('report_step')
  expect(await toolNames(step.client)).toContain('report_step')
  const refused = await plain.client.callTool({ name: 'rename_session', arguments: {} })
  expect(refused.isError).toBe(true)

  const heard: string[] = []
  for (const [id, { client }] of Object.entries({ plain, step })) {
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => void heard.push(id))
  }
  await service.notifySessionToolsChanged('step')
  await vi.waitFor(() => expect(heard).toEqual(['step']))
  disabledTools = ['get_session']
  await service.notifyBuiltinConfigChanged()
  await vi.waitFor(() => expect(heard).toHaveLength(3))
  expect(await toolNames(plain.client)).not.toContain('get_session')
})

it('ends the oldest of too many bridges, and all of them as the service stops', async () => {
  const service = await start()
  const oldest = await connect(service, 's1')
  const rest = []
  for (let n = 0; n < 8; n++) rest.push(await connect(service, 's1'))
  await oldest.closed
  expect(await whoami(rest[0]!.client)).toBe('s1')
  await service.stop()
  await Promise.all(rest.map(({ closed }) => closed))
})

it('leaves the names of other servers and the key of a terminal to the router', async () => {
  const routed: string[] = []
  const answer = (kind: string, socket: Duplex, name: string): void => {
    routed.push(`${kind} ${name}`)
    socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n')
  }
  const service = await start({
    router: {
      upgrade: (socket: Duplex, _head: Buffer, _caller: unknown, name: string) =>
        answer('server', socket, name),
      upgradeEmpty: (socket: Duplex, _head: Buffer, name: string) => answer('empty', socket, name),
      forget: () => {},
    } as unknown as ArtifactServiceDeps['router'],
    terminal: { key: () => TERMINAL_KEY, caller: () => null },
    turnedOff: (id) => id === 'off',
  })
  // A project's own file may name a server like ours, which stays the project's.
  await upgrade(service, tokenOf(service, 's1'), SERVICE_NAME)
  await upgrade(service, TERMINAL_KEY)
  // An agent that starts its bridges again would fail each message over one refused.
  await upgrade(service, tokenOf(service, 'off'))
  expect(routed).toEqual([
    `server ${SERVICE_NAME}`,
    `empty ${SERVICE_BRIDGE_NAME}`,
    `empty ${SERVICE_NAME}`,
  ])
})
