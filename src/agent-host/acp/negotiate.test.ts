// Protocol negotiation tests for DualAcpConnection: verifies dual-stack `initialize` capability
// parity (including `elicitation.form` for Antigravity, OMP, and Droid) across v1/v2 handshakes.

import { agent as v1Agent, methods as v1Methods } from '@agentclientprotocol/sdk/unstable'
import { threadFromSnapshot, type ThreadState } from '@shared/thread'
import { describe, expect, it } from 'vitest'
import type { PermissionAnswer, PermissionRequest, SessionTarget } from '../connection'
import { newTurnScope } from '../session-updates'
import { inProcessTransport, type AcpHooks } from './connection'
import { DualAcpConnection, dualInitializeParams } from './negotiate'

function makeHooks(overrides: Partial<AcpHooks> = {}): AcpHooks {
  return {
    agentId: 'antigravity',
    name: 'Google Antigravity',
    account: () => {},
    traffic: () => {},
    ignored: () => {},
    log: () => {},
    ...overrides,
  }
}

function makeTarget(
  onPermission: (req: PermissionRequest, signal: AbortSignal) => Promise<PermissionAnswer>,
): SessionTarget {
  const thread: ThreadState = threadFromSnapshot({
    session: {
      id: 'kettu-s1',
      agentId: 'antigravity',
      projectPath: '/repo',
      acpSessionId: 's1',
      status: 'ready',
      title: null,
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: null,
      turnStartUsed: null,
      createdAt: 0,
      updatedAt: 0,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
    },
    entries: [],
    seq: 0,
  })
  let seq = 0
  const scope = newTurnScope()
  return {
    context: () => ({
      thread,
      replaying: false,
      cancelling: false,
      scope,
      now: 1_000,
      nextId: () => `e:${++seq}`,
      sessionIdFor: (id) => id,
    }),
    apply: () => {},
    requestPermission: onPermission,
    send: () => {},
    startMode: () => null,
  }
}

describe('DualAcpConnection initialize capability parity (#6419)', () => {
  it('advertises elicitation.form in both capabilities and clientCapabilities for antigravity, omp, and droid', () => {
    for (const agentId of [
      'antigravity',
      'antigravity~work',
      'omp',
      'omp~work',
      'droid',
      'droid~work',
    ] as const) {
      const params = dualInitializeParams('1.0.0', agentId)
      expect(params.capabilities).toMatchObject({ elicitation: { form: {}, url: {} } })
      expect(params.clientCapabilities).toMatchObject({ elicitation: { form: {}, url: {} } })
    }
    for (const agentId of [undefined, 'codex', 'claude-code', 'goose', 'cursor'] as const) {
      const params = dualInitializeParams('1.0.0', agentId)
      expect((params.capabilities as Record<string, unknown>).elicitation).toEqual({ url: {} })
      expect((params.clientCapabilities as Record<string, unknown>).elicitation).toEqual({
        url: {},
      })
    }
  })

  it('sends matching elicitation.form in both wire fields when agy replies protocolVersion 1 without a second initialize', async () => {
    const toAgent = new TransformStream<unknown, unknown>()
    const toClient = new TransformStream<unknown, unknown>()
    const reader = toAgent.readable.getReader()
    const writer = toClient.writable.getWriter()
    const seenInits: Record<string, unknown>[] = []

    void (async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const msg = value as {
          id?: string | number
          method?: string
          params?: Record<string, unknown>
        }
        if (msg.method === 'initialize' && msg.id !== undefined) {
          seenInits.push(msg.params ?? {})
          await writer.write({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: 'Antigravity ACP Server', version: '1.5.31' },
              agentCapabilities: { loadSession: true },
            },
          })
        }
      }
    })()

    const conn = DualAcpConnection.connect(
      {
        kind: 'messages',
        stream: { readable: toClient.readable, writable: toAgent.writable },
        close: () => {
          void toAgent.writable.close().catch(() => {})
        },
      },
      makeHooks({ agentId: 'antigravity~profile' }),
    )
    const init = await conn.initialize('1.0.0')
    expect(init.protocolVersion).toBe(1)
    expect(conn.protocolVersion).toBe(1)
    expect(seenInits).toHaveLength(1)
    expect(seenInits[0]).toMatchObject({
      protocolVersion: 2,
      capabilities: { elicitation: { form: {}, url: {} } },
      clientCapabilities: { elicitation: { form: {}, url: {} } },
    })
    conn.close()
  })

  it('handles ask_question form elicitation on a v1 antigravity server negotiated through DualAcpConnection', async () => {
    let seenInitParams: Record<string, unknown> | null = null
    let elicitationAnswer: unknown = null
    const agyV1 = v1Agent({ name: 'Antigravity ACP Server' })
      .onRequest(v1Methods.agent.initialize, (ctx) => {
        seenInitParams = ctx.params as unknown as Record<string, unknown>
        return {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.31' },
          agentCapabilities: { loadSession: true },
        }
      })
      .onRequest(v1Methods.agent.session.new, () => ({ sessionId: 's1' }))
      .onRequest(v1Methods.agent.session.prompt, async (ctx) => {
        elicitationAnswer = await ctx.client.request(v1Methods.client.elicitation.create, {
          sessionId: 's1',
          mode: 'form',
          toolCallId: 'ask-dual-1',
          message: 'Pick an option',
          requestedSchema: {
            type: 'object',
            properties: {
              q0: {
                type: 'string',
                title: 'Which mode?',
                oneOf: [
                  { const: 'reading', title: 'Reading View' },
                  { const: 'live', title: 'Live Preview' },
                ],
              },
            },
          },
        })
        return { stopReason: 'end_turn' as const }
      })

    const asked: PermissionRequest[] = []
    const conn = DualAcpConnection.connect(inProcessTransport(agyV1), makeHooks())
    const init = await conn.initialize('1.0.0')
    expect(init.protocolVersion).toBe(1)
    expect(seenInitParams).toMatchObject({
      clientCapabilities: { elicitation: { form: {}, url: {} } },
    })

    const { sessionId } = await conn.newSession('/repo')
    conn.register(
      sessionId,
      makeTarget(async (req) => {
        asked.push(req)
        return { answers: [{ question: 0, choices: [1] }] }
      }),
    )

    const result = await conn.prompt(sessionId, [{ type: 'text', text: 'start' }])
    expect(result.stopReason).toBe('end_turn')
    expect(asked).toHaveLength(1)
    expect(asked[0]?.questions?.[0]?.question).toBe('Which mode?')
    expect(elicitationAnswer).toEqual({ action: 'accept', content: { q0: 'live' } })
    conn.close()
  })

  it('handles OMP formDialog elicitation on a v1 OMP server negotiated through DualAcpConnection (#6166)', async () => {
    let elicitationAnswer: unknown = null
    const ompV1 = v1Agent({ name: 'omp' })
      .onRequest(v1Methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentInfo: { name: 'omp', version: '19.5.0' },
        agentCapabilities: { loadSession: true },
      }))
      .onRequest(v1Methods.agent.session.new, () => ({ sessionId: 'omp-dual-1' }))
      .onRequest(v1Methods.agent.session.prompt, async (ctx) => {
        elicitationAnswer = await ctx.client.request(v1Methods.client.elicitation.create, {
          sessionId: 'omp-dual-1',
          mode: 'form',
          message: 'Fill in the form',
          requestedSchema: {
            type: 'object',
            properties: {
              db: {
                type: 'string',
                title: 'Which database?',
                oneOf: [
                  { const: 'sqlite', title: 'SQLite' },
                  { const: 'postgres', title: 'PostgreSQL' },
                ],
              },
              db__other: {
                type: 'string',
                title: 'Which database? — Other',
              },
            },
          },
        })
        return { stopReason: 'end_turn' as const }
      })

    const asked: PermissionRequest[] = []
    const conn = DualAcpConnection.connect(
      inProcessTransport(ompV1),
      makeHooks({ agentId: 'omp', name: 'OMP' }),
    )
    const init = await conn.initialize('1.0.0')
    expect(init.protocolVersion).toBe(1)

    const { sessionId } = await conn.newSession('/repo')
    conn.register(
      sessionId,
      makeTarget(async (req) => {
        asked.push(req)
        return { answers: [{ question: 0, choices: [1] }] }
      }),
    )

    const result = await conn.prompt(sessionId, [{ type: 'text', text: 'ask me' }])
    expect(result.stopReason).toBe('end_turn')
    expect(asked).toHaveLength(1)
    expect(asked[0]?.questions?.[0]).toMatchObject({
      question: 'Which database?',
      allowsText: true,
    })
    expect(elicitationAnswer).toEqual({ action: 'accept', content: { db: 'postgres' } })
    conn.close()
  })
})

describe('DualAcpConnection with a v1 agent that echoes the requested version', () => {
  it('speaks v1 when a version 2 answer only has the v1 shape', async () => {
    const sessionParams: Record<string, unknown>[] = []
    const record = (params: unknown): void => {
      sessionParams.push(params as Record<string, unknown>)
    }
    const echoing = v1Agent({ name: 'echoing' })
      .onRequest(v1Methods.agent.initialize, (ctx) => ({
        protocolVersion: ctx.params.protocolVersion,
        agentInfo: { name: 'echoing', version: '0.2.1' },
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true, sse: true },
          sessionCapabilities: { resume: {} },
        },
      }))
      .onRequest(v1Methods.agent.session.new, (ctx) => {
        record(ctx.params)
        return { sessionId: 's1' }
      })
      .onRequest(v1Methods.agent.session.load, (ctx) => {
        record(ctx.params)
        return {}
      })
      .onRequest(v1Methods.agent.session.resume, (ctx) => {
        record(ctx.params)
        return {}
      })

    const conn = DualAcpConnection.connect(
      inProcessTransport(echoing),
      makeHooks({ agentId: 'autohand', name: 'Autohand Code' }),
    )
    const init = await conn.initialize('1.0.0')
    expect(conn.protocolVersion).toBe(1)
    expect(init).toMatchObject({
      protocolVersion: 1,
      version: '0.2.1',
      capabilities: { loadSession: true, mcpHttp: true, mcpSse: true, mcpStdio: true },
    })

    await conn.newSession('/repo')
    await conn.loadSession('s1', '/repo')
    await conn.resumeSession('s1', '/repo')
    expect(sessionParams.map((params) => params.mcpServers)).toEqual([[], [], []])

    const server = {
      type: 'http' as const,
      name: 'docs',
      url: 'http://127.0.0.1:1/mcp',
      headers: [],
    }
    await conn.newSession('/repo', { mcpServers: [server] })
    expect(sessionParams.at(-1)?.mcpServers).toMatchObject([{ type: 'http', name: 'docs' }])
    conn.close()
  })

  it.each([
    ['with v2 capabilities', { capabilities: { session: { mcp: { http: {} } } } }],
    ['with both shapes', { capabilities: { session: {} }, agentCapabilities: {} }],
    ['without capabilities', {}],
  ])('keeps v2 for an answer %s', async (_name, shape) => {
    const toAgent = new TransformStream<unknown, unknown>()
    const toClient = new TransformStream<unknown, unknown>()
    const reader = toAgent.readable.getReader()
    const writer = toClient.writable.getWriter()
    void (async () => {
      const { value } = await reader.read()
      await writer.write({
        jsonrpc: '2.0',
        id: (value as { id: string }).id,
        result: { protocolVersion: 2, info: { name: 'v2', version: '1.0.0' }, ...shape },
      })
    })()

    const conn = DualAcpConnection.connect(
      {
        kind: 'messages',
        stream: { readable: toClient.readable, writable: toAgent.writable },
        close: () => {
          void toAgent.writable.close().catch(() => {})
        },
      },
      makeHooks({ agentId: 'goose', name: 'Goose' }),
    )
    const init = await conn.initialize('1.0.0')
    expect(init.protocolVersion).toBe(2)
    expect(conn.protocolVersion).toBe(2)
    conn.close()
  })
})

it.each([
  ['gemini', true],
  ['antigravity', false],
  ['omp', false],
  ['fake-agent', false],
] as const)(
  'says of a session it prompted in %s whether a subagent may run on untold: %s',
  async (agentId, may) => {
    const app = v1Agent({ name: agentId })
      .onRequest(v1Methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentInfo: { name: agentId, version: '1.0.0' },
        agentCapabilities: {},
      }))
      .onRequest(v1Methods.agent.session.new, () => ({ sessionId: 's1' }))
      .onRequest(v1Methods.agent.session.prompt, () => ({ stopReason: 'end_turn' }))
    const conn = DualAcpConnection.connect(inProcessTransport(app), makeHooks({ agentId }))
    await conn.initialize('1.0.0')
    const { sessionId } = await conn.newSession('/repo')
    expect(conn.mayRunUntoldSubagents(sessionId)).toBe(false)
    await conn.prompt(sessionId, [{ type: 'text', text: 'Go on' }])
    expect(conn.mayRunUntoldSubagents(sessionId)).toBe(may)
    expect(conn.mayRunUntoldSubagents('other')).toBe(false)
    conn.close()
  },
)
