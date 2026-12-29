import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agent,
  methods,
  RequestError,
  type AgentContext,
  type SessionUpdate,
  type StopReason,
  type ToolCallUpdate,
} from '@agentclientprotocol/sdk/unstable'
import { applyPatches, threadFromSnapshot } from '@shared/thread'
import type { SessionTarget } from '../connection'
import type { ProcessControl, ProcessId, ProcessRow } from '../process-tree'
import { newTurnScope, type MapperEffect } from '../session-updates'
import { AcpConnection, inProcessTransport, type AcpOptions } from './connection'

const connections: AcpConnection[] = []

afterEach(() => {
  for (const conn of connections.splice(0)) conn.close()
  vi.useRealTimers()
})

function makeTarget(sessionId: string, agentId = 'qoder') {
  const session = {
    id: sessionId,
    agentId,
    acpSessionId: sessionId,
    projectPath: '/repo',
    title: null,
    status: 'running',
    createdAt: 0,
    updatedAt: 0,
    config: [],
    commands: [],
    usage: null,
    error: null,
    turnStartedAt: null,
    turnStartUsed: null,
    parentId: null,
    origin: 'user',
    subagent: null,
    routine: null,
    queue: [],
    queuePaused: false,
  } as const
  const thread = threadFromSnapshot({ session, entries: [], seq: 0 } as never)
  const scope = newTurnScope()
  let seq = 0
  const effects: MapperEffect[] = []
  const target: SessionTarget = {
    context: () => ({
      thread,
      scope,
      replaying: false,
      cancelling: false,
      now: Date.now(),
      nextId: () => `e:${++seq}`,
      sessionIdFor: () => null,
    }),
    apply: (output) => {
      effects.push(...output.effects)
    },
    requestPermission: async () => ({ optionId: 'allow' }),
    send: () => {},
    startMode: () => null,
    readProjectFile: async () => null,
  }
  return { target, effects }
}

function makeControl(listWithCommand?: () => Promise<ProcessRow[]>): ProcessControl {
  return {
    platform: 'darwin',
    list: async () => [],
    ...(listWithCommand ? { listWithCommand } : {}),
    kill: () => {},
    taskkill: async () => {},
    delay: async () => {},
  }
}

interface TestAgent {
  connection: AcpConnection
  onPrompt: (
    handler: (client: AgentContext, sessionId: string, turnIndex: number) => Promise<StopReason>,
  ) => void
}

async function connectPlain(
  options: {
    agentId?: AcpOptions['agentId']
    process?: ProcessId
    processControl?: ProcessControl
    plainCommandPollDelaysMs?: readonly number[]
  } = {},
): Promise<TestAgent> {
  let sessionSeq = 0
  let turnSeq = 0
  let promptHandler: (
    client: AgentContext,
    sessionId: string,
    turnIndex: number,
  ) => Promise<StopReason> = async () => 'end_turn'

  const app = agent({ name: options.agentId ?? 'qoder' })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentInfo: { name: options.agentId ?? 'qoder', version: '1.0.0' },
      agentCapabilities: {},
    }))
    .onRequest(methods.agent.session.new, () => ({ sessionId: `s-${++sessionSeq}` }))
    .onRequest(methods.agent.session.close, () => ({}))
    .onRequest(methods.agent.session.delete, () => ({}))
    .onRequest(methods.agent.session.prompt, async (ctx) => {
      const stopReason = await promptHandler(ctx.client, ctx.params.sessionId, ++turnSeq)
      return { stopReason }
    })

  const connection = AcpConnection.connect(inProcessTransport(app), {
    traffic: () => {},
    account: () => {},
    ignored: () => {},
    log: () => {},
    agentId: options.agentId ?? 'qoder',
    name: 'Qoder',
    platform: 'darwin',
    ...(options.process ? { process: options.process } : {}),
    ...(options.processControl ? { processControl: options.processControl } : {}),
    ...(options.plainCommandPollDelaysMs
      ? { plainCommandPollDelaysMs: options.plainCommandPollDelaysMs }
      : {}),
  })
  connections.push(connection)
  await connection.initialize('1.0.0')
  return {
    connection,
    onPrompt: (handler) => {
      promptHandler = handler
    },
  }
}

function sendUpdate(client: AgentContext, sessionId: string, update: SessionUpdate) {
  return client.notify(methods.client.session.update, { sessionId, update })
}

async function emitBgCommand(
  client: AgentContext,
  sessionId: string,
  toolCallId: string,
  command: string,
  status: 'completed' | 'failed' | 'cancelled' = 'completed',
) {
  await sendUpdate(client, sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: command,
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command, run_in_background: true },
  })
  await sendUpdate(client, sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: status as ToolCallUpdate['status'],
  })
}

const bgRunning = (effects: readonly MapperEffect[]) =>
  effects.filter((e) => e.kind === 'backgroundRunning')

describe('plain ACP v1 background command tracking', () => {
  it('clears background state after turn end when the command is absent from the process table', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(100_000)
    const root: ProcessId = { pid: 500, startedAt: 90_000 }
    let calls = 0
    const { connection, onPrompt } = await connectPlain({
      process: root,
      processControl: makeControl(async () => {
        calls++
        return [{ pid: 500, ppid: 1, pgid: 500, startedAt: 90_000, command: 'qoder --acp' }]
      }),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'start server' }])
    expect(effects.some((e) => e.kind === 'background')).toBe(true)
    expect(bgRunning(effects)).toEqual([])

    await vi.advanceTimersByTimeAsync(1_500)
    expect(calls).toBe(1)
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('keeps holding while the process lives, backs off, and clears once it exits', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(200_000)
    const root: ProcessId = { pid: 500, startedAt: 190_000 }
    let alive = true
    const pollTimes: number[] = []
    const { connection, onPrompt } = await connectPlain({
      process: root,
      processControl: makeControl(async () => {
        pollTimes.push(Date.now())
        const rows: ProcessRow[] = [
          { pid: 500, ppid: 1, pgid: 500, startedAt: 190_000, command: 'qoder --acp' },
        ]
        if (alive) {
          rows.push({
            pid: 501,
            ppid: 500,
            pgid: 501,
            startedAt: 200_000,
            command: 'npm run dev',
          })
        }
        return rows
      }),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'start' }])

    // 1.5s -> 5s -> 15s -> 30s -> 60s -> 60s
    await vi.advanceTimersByTimeAsync(1_500)
    expect(bgRunning(effects)).toEqual([])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bgRunning(effects)).toEqual([])
    await vi.advanceTimersByTimeAsync(15_000)
    expect(bgRunning(effects)).toEqual([])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(bgRunning(effects)).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(bgRunning(effects)).toEqual([])

    alive = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
    expect(pollTimes).toEqual([201_500, 206_500, 221_500, 251_500, 311_500, 371_500])
  })

  it('keeps holding when one of two commands exits and releases once both exit', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(300_000)
    const root: ProcessId = { pid: 500, startedAt: 290_000 }
    let firstAlive = true
    let secondAlive = true
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => {
        const rows: ProcessRow[] = [
          { pid: 500, ppid: 1, pgid: 500, startedAt: 290_000, command: 'qoder --acp' },
        ]
        if (firstAlive) {
          rows.push({ pid: 501, ppid: 500, pgid: 501, startedAt: 300_000, command: 'npm run dev' })
        }
        if (secondAlive) {
          rows.push({ pid: 502, ppid: 500, pgid: 502, startedAt: 300_000, command: 'pnpm watch' })
        }
        return rows
      }),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      await emitBgCommand(client, id, 'bg-2', 'pnpm watch')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'start two' }])

    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([])

    firstAlive = false
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([])

    secondAlive = false
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('does not treat a reused PID with a different startedAt as the same command', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(400_000)
    const root: ProcessId = { pid: 500, startedAt: 390_000 }
    let childStartedAt = 400_000
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => [
        { pid: 500, ppid: 1, pgid: 500, startedAt: 390_000, command: 'qoder --acp' },
        { pid: 501, ppid: 500, pgid: 501, startedAt: childStartedAt, command: 'npm run dev' },
      ]),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'start' }])

    // First poll binds (pid: 501, startedAt: 400_000).
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([])

    // PID 501 is now a different process started much later.
    childStartedAt = 420_000
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('falls back to findUniqueDirectChild when one unbound command does not match by text', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(500_000)
    const root: ProcessId = { pid: 500, startedAt: 490_000 }
    let alive = true
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => {
        const rows: ProcessRow[] = [
          { pid: 500, ppid: 1, pgid: 500, startedAt: 490_000, command: 'qoder --acp' },
        ]
        if (alive) {
          rows.push({
            pid: 505,
            ppid: 500,
            pgid: 505,
            startedAt: 500_050,
            command: '/usr/local/bin/custom-opaque-worker',
          })
        }
        return rows
      }),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'make dev-server')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'start' }])

    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([])

    alive = false
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('releases on turn end when process listing fails, pid is missing, or platform cannot list', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(600_000)
    const root: ProcessId = { pid: 500, startedAt: 590_000 }

    // 1. Missing root PID.
    const noPid = await connectPlain({
      plainCommandPollDelaysMs: [100],
      processControl: makeControl(async () => []),
    })
    const s1 = (await noPid.connection.newSession('/repo')).sessionId
    const t1 = makeTarget(s1)
    noPid.connection.register(s1, t1.target)
    noPid.onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      return 'end_turn'
    })
    await noPid.connection.prompt(s1, [{ type: 'text', text: 'go' }])
    expect(bgRunning(t1.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    // 2. Platform has no listWithCommand.
    const noList = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100],
      processControl: makeControl(undefined),
    })
    const s2 = (await noList.connection.newSession('/repo')).sessionId
    const t2 = makeTarget(s2)
    noList.connection.register(s2, t2.target)
    noList.onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      return 'end_turn'
    })
    await noList.connection.prompt(s2, [{ type: 'text', text: 'go' }])
    expect(bgRunning(t2.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    // 3. listWithCommand throws an error.
    const failing = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100],
      processControl: makeControl(async () => {
        throw new Error('ps failed')
      }),
    })
    const s3 = (await failing.connection.newSession('/repo')).sessionId
    const t3 = makeTarget(s3)
    failing.connection.register(s3, t3.target)
    failing.onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      return 'end_turn'
    })
    await failing.connection.prompt(s3, [{ type: 'text', text: 'go' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t3.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('tracks Monitor with a command and releases Monitor without a command on turn end', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(700_000)
    const root: ProcessId = { pid: 500, startedAt: 690_000 }
    let alive = true
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => {
        const rows: ProcessRow[] = [
          { pid: 500, ppid: 1, pgid: 500, startedAt: 690_000, command: 'qoder --acp' },
        ]
        if (alive) {
          rows.push({
            pid: 510,
            ppid: 500,
            pgid: 510,
            startedAt: 700_000,
            command: 'tail -f app.log',
          })
        }
        return rows
      }),
    })

    // Monitor without command releases immediately at turn end.
    const s1 = (await connection.newSession('/repo')).sessionId
    const t1 = makeTarget(s1)
    connection.register(s1, t1.target)
    onPrompt(async (client, id) => {
      await sendUpdate(client, id, {
        sessionUpdate: 'tool_call',
        toolCallId: 'mon-1',
        title: 'Monitor',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { description: 'Watch build' },
        _meta: { claudeCode: { toolName: 'Monitor' } },
      })
      return 'end_turn'
    })
    await connection.prompt(s1, [{ type: 'text', text: 'watch' }])
    expect(bgRunning(t1.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    // Monitor with command stays while running and releases once exited.
    const s2 = (await connection.newSession('/repo')).sessionId
    const t2 = makeTarget(s2)
    connection.register(s2, t2.target)
    onPrompt(async (client, id) => {
      await sendUpdate(client, id, {
        sessionUpdate: 'tool_call',
        toolCallId: 'mon-2',
        title: 'Monitor',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'tail -f app.log' },
        _meta: { claudeCode: { toolName: 'Monitor' } },
      })
      return 'end_turn'
    })
    await connection.prompt(s2, [{ type: 'text', text: 'watch log' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t2.effects)).toEqual([])
    alive = false
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t2.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('never holds for failed or cancelled calls and clears when a call fails mid-turn', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(800_000)
    const root: ProcessId = { pid: 500, startedAt: 790_000 }
    let listCalls = 0
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100],
      processControl: makeControl(async () => {
        listCalls++
        return []
      }),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    // Direct failed and cancelled updates never emit background at all.
    onPrompt(async (client, id) => {
      await sendUpdate(client, id, {
        sessionUpdate: 'tool_call',
        toolCallId: 'fail-1',
        title: 'npm run dev',
        kind: 'execute',
        status: 'failed',
        rawInput: { command: 'npm run dev', run_in_background: true },
      })
      await sendUpdate(client, id, {
        sessionUpdate: 'tool_call',
        toolCallId: 'cancel-1',
        title: 'npm run dev',
        kind: 'execute',
        status: 'cancelled' as NonNullable<ToolCallUpdate['status']>,
        rawInput: { command: 'npm run dev', run_in_background: true },
      })
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'fail directly' }])
    await vi.advanceTimersByTimeAsync(500)
    expect(effects.filter((e) => e.kind === 'background')).toEqual([])
    expect(bgRunning(effects)).toEqual([])
    expect(listCalls).toBe(0)

    // Started in_progress then updated to failed or cancelled clears immediately.
    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'fail-2', 'npm run dev', 'failed')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'fail later' }])
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'cancel-2', 'npm run dev', 'cancelled')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'cancel later' }])
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
    await vi.advanceTimersByTimeAsync(500)
    expect(listCalls).toBe(0)
  })

  it('does not clear a newer command started while a process poll is in flight', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(900_000)
    const root: ProcessId = { pid: 500, startedAt: 890_000 }
    let releaseFirstPoll: ((rows: ProcessRow[]) => void) | null = null
    let pollCount = 0
    let secondAlive = true
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => {
        pollCount++
        if (pollCount === 1) {
          return new Promise<ProcessRow[]>((resolve) => {
            releaseFirstPoll = resolve
          })
        }
        const rows: ProcessRow[] = [
          { pid: 500, ppid: 1, pgid: 500, startedAt: 890_000, command: 'qoder --acp' },
        ]
        if (secondAlive) {
          rows.push({
            pid: 520,
            ppid: 500,
            pgid: 520,
            startedAt: 900_100,
            command: 'pnpm second-server',
          })
        }
        return rows
      }),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    onPrompt(async (client, id, turn) => {
      if (turn === 1) await emitBgCommand(client, id, 'bg-1', 'pnpm first-server')
      else await emitBgCommand(client, id, 'bg-2', 'pnpm second-server')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'first' }])

    await vi.advanceTimersByTimeAsync(100)
    expect(releaseFirstPoll).not.toBeNull()

    // While the first poll is still awaiting, start a new turn with a second command.
    const secondTurn = connection.prompt(sessionId, [{ type: 'text', text: 'second' }])
    await secondTurn

    // Now the stale first poll resolves with an empty table (first command already gone).
    releaseFirstPoll!([
      { pid: 500, ppid: 1, pgid: 500, startedAt: 890_000, command: 'qoder --acp' },
    ])
    await vi.advanceTimersByTimeAsync(0)

    // Must not clear because the second command was started after the poll began.
    expect(bgRunning(effects)).toEqual([])

    // Next poll sees the second command still alive.
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([])

    // Once the second command exits, it releases.
    secondAlive = false
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('stops timers and emits nothing after session close, unregister, or connection close', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_000_000)
    const root: ProcessId = { pid: 500, startedAt: 990_000 }
    let releasePoll: ((rows: ProcessRow[]) => void) | null = null
    let pollCalls = 0
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => {
        pollCalls++
        return new Promise<ProcessRow[]>((resolve) => {
          releasePoll = resolve
        })
      }),
    })
    const { sessionId } = await connection.newSession('/repo')
    const { target, effects } = makeTarget(sessionId)
    connection.register(sessionId, target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-1', 'npm run dev')
      return 'end_turn'
    })
    await connection.prompt(sessionId, [{ type: 'text', text: 'start' }])

    await vi.advanceTimersByTimeAsync(100)
    expect(pollCalls).toBe(1)

    await connection.closeSession(sessionId)
    releasePoll!([])
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(500)
    expect(bgRunning(effects)).toEqual([])
    expect(pollCalls).toBe(1)

    // Also verify connection.close() stops watching sessions.
    const s2 = (await connection.newSession('/repo')).sessionId
    const t2 = makeTarget(s2)
    connection.register(s2, t2.target)
    await connection.prompt(s2, [{ type: 'text', text: 'start 2' }])
    connection.close()
    await vi.advanceTimersByTimeAsync(500)
    expect(bgRunning(t2.effects)).toEqual([])
    expect(pollCalls).toBe(1)
  })

  it('shares one process list poll and one single-flight timer across sessions on the same connection', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_100_000)
    const root: ProcessId = { pid: 500, startedAt: 1_090_000 }
    let pollCalls = 0
    let releasePoll: ((rows: ProcessRow[]) => void) | null = null
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => {
        pollCalls++
        return new Promise<ProcessRow[]>((resolve) => {
          releasePoll = resolve
        })
      }),
    })

    const s1 = (await connection.newSession('/repo')).sessionId
    const s2 = (await connection.newSession('/repo')).sessionId
    const t1 = makeTarget(s1)
    const t2 = makeTarget(s2)
    connection.register(s1, t1.target)
    connection.register(s2, t2.target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, `bg-${id}`, `npm run dev -- ${id}`)
      return 'end_turn'
    })
    await Promise.all([
      connection.prompt(s1, [{ type: 'text', text: 'one' }]),
      connection.prompt(s2, [{ type: 'text', text: 'two' }]),
    ])

    await vi.advanceTimersByTimeAsync(100)
    expect(pollCalls).toBe(1)

    // Still in flight: advancing time does not overlap a second listWithCommand call.
    await vi.advanceTimersByTimeAsync(500)
    expect(pollCalls).toBe(1)

    releasePoll!([{ pid: 500, ppid: 1, pgid: 500, startedAt: 1_090_000, command: 'qoder --acp' }])
    await vi.advanceTimersByTimeAsync(0)

    expect(bgRunning(t1.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
    expect(bgRunning(t2.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('reconciles after cancelled and failing prompts too', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_200_000)
    const root: ProcessId = { pid: 500, startedAt: 1_190_000 }
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100],
      processControl: makeControl(async () => [
        { pid: 500, ppid: 1, pgid: 500, startedAt: 1_190_000, command: 'qoder --acp' },
      ]),
    })

    const s1 = (await connection.newSession('/repo')).sessionId
    const t1 = makeTarget(s1)
    connection.register(s1, t1.target)
    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-cancel', 'npm run dev')
      return 'cancelled'
    })
    await connection.prompt(s1, [{ type: 'text', text: 'cancel me' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    const s2 = (await connection.newSession('/repo')).sessionId
    const t2 = makeTarget(s2)
    connection.register(s2, t2.target)
    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, 'bg-err', 'npm run dev')
      throw RequestError.internalError(undefined, 'boom')
    })
    await expect(connection.prompt(s2, [{ type: 'text', text: 'fail me' }])).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t2.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('does not attach plain background polling to antigravity or omp connections', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_300_000)
    const root: ProcessId = { pid: 500, startedAt: 1_290_000 }
    let listCalls = 0
    for (const agentId of ['antigravity', 'omp'] as const) {
      const { connection, onPrompt } = await connectPlain({
        agentId,
        process: root,
        plainCommandPollDelaysMs: [100],
        processControl: makeControl(async () => {
          listCalls++
          return []
        }),
      })
      const { sessionId } = await connection.newSession('/repo')
      const { target, effects } = makeTarget(sessionId, agentId)
      connection.register(sessionId, target)
      onPrompt(async (client, id) => {
        await emitBgCommand(client, id, 'bg-skip', 'npm run dev')
        return 'end_turn'
      })
      await connection.prompt(sessionId, [{ type: 'text', text: 'start' }])
      await vi.advanceTimersByTimeAsync(500)
      expect(bgRunning(effects)).toEqual([])
    }
    expect(listCalls).toBe(0)
  })

  it('tracks reused toolCallIds across turns by mapped entryId without dropping live commands or losing new ones', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_400_000)
    const root: ProcessId = { pid: 500, startedAt: 1_390_000 }
    let rows: ProcessRow[] = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_390_000, command: 'qoder --acp' },
      { pid: 601, ppid: 500, pgid: 601, startedAt: 1_400_000, command: 'sleep 300' },
    ]
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => rows),
    })

    const makeStatefulTarget = (sessionId: string) => {
      const session = {
        id: sessionId,
        agentId: 'qoder',
        acpSessionId: sessionId,
        projectPath: '/repo',
        title: null,
        status: 'running',
        createdAt: 0,
        updatedAt: 0,
        config: [],
        commands: [],
        usage: null,
        error: null,
        turnStartedAt: null,
        turnStartUsed: null,
        parentId: null,
        origin: 'user',
        subagent: null,
        routine: null,
        queue: [],
        queuePaused: false,
      } as const
      let thread = threadFromSnapshot({ session, entries: [], seq: 0 } as never)
      let scope = newTurnScope()
      let seq = 0
      const effects: MapperEffect[] = []
      const target: SessionTarget = {
        context: () => ({
          thread,
          scope,
          replaying: false,
          cancelling: false,
          now: Date.now(),
          nextId: () => `e:${++seq}`,
          sessionIdFor: () => null,
        }),
        apply: (output) => {
          thread = applyPatches(thread, output.patches)
          effects.push(...output.effects)
        },
        requestPermission: async () => ({ optionId: 'allow' }),
        send: () => {},
        startMode: () => null,
        readProjectFile: async () => null,
      }
      return {
        target,
        effects,
        nextTurn: () => {
          scope = newTurnScope()
        },
      }
    }

    // 1. Turn 1 call_1 starts a background command and completes; Turn 2 reuses call_1 for a failed
    // foreground tool and Turn 3 reuses call_1 for a cancelled tool -> Turn 1 service stays tracked.
    const s1 = (await connection.newSession('/repo')).sessionId
    const t1 = makeStatefulTarget(s1)
    connection.register(s1, t1.target)

    onPrompt(async (client, id, turn) => {
      if (turn === 1) {
        await emitBgCommand(client, id, 'call_1', 'sleep 300')
        return 'end_turn'
      }
      if (turn === 2) {
        await sendUpdate(client, id, {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_1',
          title: 'Read',
          status: 'failed',
          rawInput: { path: '/missing' },
        } as SessionUpdate)
        return 'end_turn'
      }
      await sendUpdate(client, id, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_1',
        title: 'Read',
        status: 'cancelled',
        rawInput: { path: '/missing' },
      } as unknown as SessionUpdate)
      return 'end_turn'
    })

    await connection.prompt(s1, [{ type: 'text', text: 'turn 1' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([])

    t1.nextTurn()
    await connection.prompt(s1, [{ type: 'text', text: 'turn 2' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([])

    t1.nextTurn()
    await connection.prompt(s1, [{ type: 'text', text: 'turn 3' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([])

    // Only when sleep 300 actually exits does s1 release.
    rows = [{ pid: 500, ppid: 1, pgid: 500, startedAt: 1_390_000, command: 'qoder --acp' }]
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    // 2. Turn 1 call_1 starts sleep 300; Turn 2 reuses call_1 to start node server.js ->
    // both stay tracked; s2 only releases after both exit in turn.
    rows = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_390_000, command: 'qoder --acp' },
      { pid: 701, ppid: 500, pgid: 701, startedAt: 1_400_500, command: 'sleep 300' },
      { pid: 702, ppid: 500, pgid: 702, startedAt: 1_400_700, command: 'node server.js' },
    ]
    const s2 = (await connection.newSession('/repo')).sessionId
    const t2 = makeStatefulTarget(s2)
    connection.register(s2, t2.target)
    let s2Turn = 0
    onPrompt(async (client, id) => {
      if (++s2Turn === 1) {
        await emitBgCommand(client, id, 'call_1', 'sleep 300')
        return 'end_turn'
      }
      await emitBgCommand(client, id, 'call_1', 'node server.js')
      return 'end_turn'
    })

    await connection.prompt(s2, [{ type: 'text', text: 'first bg' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t2.effects)).toEqual([])

    t2.nextTurn()
    await connection.prompt(s2, [{ type: 'text', text: 'second bg' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t2.effects)).toEqual([])

    // First command exits while second is still running -> must NOT release yet.
    rows = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_390_000, command: 'qoder --acp' },
      { pid: 702, ppid: 500, pgid: 702, startedAt: 1_400_700, command: 'node server.js' },
    ]
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t2.effects)).toEqual([])

    // Second command exits -> now s2 releases.
    rows = [{ pid: 500, ppid: 1, pgid: 500, startedAt: 1_390_000, command: 'qoder --acp' }]
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t2.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    // 3. Unfinished (in_progress) call_1 receives a cross-turn update in Turn 2 -> remains one entry
    // and is cleared cleanly if cancelled.
    rows = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_390_000, command: 'qoder --acp' },
      { pid: 801, ppid: 500, pgid: 801, startedAt: 1_401_000, command: 'tail -f app.log' },
    ]
    const s3 = (await connection.newSession('/repo')).sessionId
    const t3 = makeStatefulTarget(s3)
    connection.register(s3, t3.target)
    let s3Turn = 0
    onPrompt(async (client, id) => {
      if (++s3Turn === 1) {
        await sendUpdate(client, id, {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_open',
          title: 'Bash',
          status: 'in_progress',
          rawInput: { command: 'tail -f app.log', run_in_background: true },
        } as SessionUpdate)
        return 'end_turn'
      }
      await sendUpdate(client, id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_open',
        status: 'cancelled',
      } as unknown as SessionUpdate)
      return 'end_turn'
    })

    await connection.prompt(s3, [{ type: 'text', text: 'open bg' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t3.effects)).toEqual([])

    t3.nextTurn()
    await connection.prompt(s3, [{ type: 'text', text: 'cancel open bg' }])
    expect(bgRunning(t3.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })

  it('does not hijack another session long service via unique direct child fallback on a shared process root', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_500_000)
    const root: ProcessId = { pid: 500, startedAt: 1_490_000 }
    let rows: ProcessRow[] = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_490_000, command: 'qoder --acp' },
      { pid: 601, ppid: 500, pgid: 601, startedAt: 1_500_000, command: 'node dev-server.js' },
    ]
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => rows),
    })

    const sA = (await connection.newSession('/repo')).sessionId
    const sB = (await connection.newSession('/repo')).sessionId
    const tA = makeTarget(sA)
    const tB = makeTarget(sB)
    connection.register(sA, tA.target)
    connection.register(sB, tB.target)

    const finishB = { resolve: null as (() => void) | null }
    onPrompt(async (client, id) => {
      if (id === sA) {
        await emitBgCommand(client, id, 'bg-a', 'echo done-quickly')
        return 'end_turn'
      }
      await emitBgCommand(client, id, 'bg-b', 'node dev-server.js')
      await new Promise<void>((resolve) => {
        finishB.resolve = resolve
      })
      return 'end_turn'
    })

    // Start B (stays prompting with live node dev-server.js) and run A (command already exited).
    const promptB = connection.prompt(sB, [{ type: 'text', text: 'start server' }])
    promptB.catch(() => {})
    try {
      await vi.waitFor(() => expect(finishB.resolve).not.toBeNull())
      await connection.prompt(sA, [{ type: 'text', text: 'short cmd' }])

      // A polls while B is still prompting: A must NOT hijack B's pid 601 and must release immediately.
      await vi.advanceTimersByTimeAsync(100)
      expect(bgRunning(tA.effects)).toEqual([
        { kind: 'backgroundRunning', running: false, listed: false },
      ])
      expect(bgRunning(tB.effects)).toEqual([])
    } finally {
      finishB.resolve?.()
    }
    await promptB
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(tB.effects)).toEqual([])

    rows = [{ pid: 500, ppid: 1, pgid: 500, startedAt: 1_490_000, command: 'qoder --acp' }]
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(tB.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    // Ambiguous ownership: B holds an opaque/unmatched command while an unknown direct child runs ->
    // A must NOT hijack that child via unique-direct-child fallback.
    rows = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_490_000, command: 'qoder --acp' },
      { pid: 602, ppid: 500, pgid: 602, startedAt: 1_500_300, command: 'opaque-helper' },
    ]
    const sC = (await connection.newSession('/repo')).sessionId
    const sD = (await connection.newSession('/repo')).sessionId
    const tC = makeTarget(sC)
    const tD = makeTarget(sD)
    connection.register(sC, tC.target)
    connection.register(sD, tD.target)
    const finishD = { resolve: null as (() => void) | null }
    onPrompt(async (client, id) => {
      if (id === sC) {
        await emitBgCommand(client, id, 'bg-c', 'echo short-c')
        return 'end_turn'
      }
      await emitBgCommand(client, id, 'bg-d', 'wrapped-server-command')
      await new Promise<void>((resolve) => {
        finishD.resolve = resolve
      })
      return 'end_turn'
    })
    const promptD = connection.prompt(sD, [{ type: 'text', text: 'start opaque' }])
    promptD.catch(() => {})
    try {
      await vi.waitFor(() => expect(finishD.resolve).not.toBeNull())
      await connection.prompt(sC, [{ type: 'text', text: 'short c' }])
      await vi.advanceTimersByTimeAsync(100)
      expect(bgRunning(tC.effects)).toEqual([
        { kind: 'backgroundRunning', running: false, listed: false },
      ])
    } finally {
      finishD.resolve?.()
    }
    await promptD
  })

  it('keeps both sessions held when identical commands share a process root until all matching processes exit', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_550_000)
    const root: ProcessId = { pid: 500, startedAt: 1_540_000 }
    let rows: ProcessRow[] = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_540_000, command: 'qoder --acp' },
      { pid: 701, ppid: 500, pgid: 701, startedAt: 1_550_000, command: 'npm run dev' },
      { pid: 702, ppid: 500, pgid: 702, startedAt: 1_550_010, command: 'npm run dev' },
    ]
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100, 100],
      processControl: makeControl(async () => rows),
    })

    // 1. Both sessions run identical "npm run dev" and become due at the same time -> both stay held.
    const s1 = (await connection.newSession('/repo/wt1')).sessionId
    const s2 = (await connection.newSession('/repo/wt2')).sessionId
    const t1 = makeTarget(s1)
    const t2 = makeTarget(s2)
    connection.register(s1, t1.target)
    connection.register(s2, t2.target)

    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, `bg-${id}`, 'npm run dev')
      return 'end_turn'
    })
    await Promise.all([
      connection.prompt(s1, [{ type: 'text', text: 'start 1' }]),
      connection.prompt(s2, [{ type: 'text', text: 'start 2' }]),
    ])

    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([])
    expect(bgRunning(t2.effects)).toEqual([])

    // 2. One process exits while the other is still running -> neither session releases yet.
    rows = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_540_000, command: 'qoder --acp' },
      { pid: 702, ppid: 500, pgid: 702, startedAt: 1_550_010, command: 'npm run dev' },
    ]
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([])
    expect(bgRunning(t2.effects)).toEqual([])

    // Once the second process also exits -> both sessions release.
    rows = [{ pid: 500, ppid: 1, pgid: 500, startedAt: 1_540_000, command: 'qoder --acp' }]
    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t1.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
    expect(bgRunning(t2.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])

    // 3. Same command text in two sessions where one is still prompting -> the due session stays held.
    rows = [
      { pid: 500, ppid: 1, pgid: 500, startedAt: 1_540_000, command: 'qoder --acp' },
      { pid: 703, ppid: 500, pgid: 703, startedAt: 1_550_500, command: 'npm run dev' },
      { pid: 704, ppid: 500, pgid: 704, startedAt: 1_550_510, command: 'npm run dev' },
    ]
    const s3 = (await connection.newSession('/repo/wt3')).sessionId
    const s4 = (await connection.newSession('/repo/wt4')).sessionId
    const t3 = makeTarget(s3)
    const t4 = makeTarget(s4)
    connection.register(s3, t3.target)
    connection.register(s4, t4.target)

    const finishS4 = { resolve: null as (() => void) | null }
    onPrompt(async (client, id) => {
      await emitBgCommand(client, id, `bg-${id}`, 'npm run dev')
      if (id === s4) {
        await new Promise<void>((resolve) => {
          finishS4.resolve = resolve
        })
      }
      return 'end_turn'
    })

    const promptS4 = connection.prompt(s4, [{ type: 'text', text: 'start 4' }])
    promptS4.catch(() => {})
    try {
      await vi.waitFor(() => expect(finishS4.resolve).not.toBeNull())
      await connection.prompt(s3, [{ type: 'text', text: 'start 3' }])
      await vi.advanceTimersByTimeAsync(100)
      expect(bgRunning(t3.effects)).toEqual([])
    } finally {
      finishS4.resolve?.()
    }
    await promptS4
  })

  it('starts polling immediately when a background command update arrives outside an active prompt', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    vi.setSystemTime(1_600_000)
    const root: ProcessId = { pid: 500, startedAt: 1_590_000 }
    const { connection, onPrompt } = await connectPlain({
      process: root,
      plainCommandPollDelaysMs: [100],
      processControl: makeControl(async () => [
        { pid: 500, ppid: 1, pgid: 500, startedAt: 1_590_000, command: 'qoder --acp' },
      ]),
    })

    const sid = (await connection.newSession('/repo')).sessionId
    const t = makeTarget(sid)
    connection.register(sid, t.target)

    let agentClient: AgentContext | null = null
    onPrompt(async (client) => {
      agentClient = client
      return 'end_turn'
    })
    await connection.prompt(sid, [{ type: 'text', text: 'hi' }])
    expect(agentClient).not.toBeNull()

    // Late background command update arrives after prompt already finished (not prompting, not replaying).
    await sendUpdate(agentClient!, sid, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-late',
      status: 'completed',
      rawInput: { command: 'sleep 5', run_in_background: true },
    } as SessionUpdate)

    await vi.advanceTimersByTimeAsync(100)
    expect(bgRunning(t.effects)).toEqual([
      { kind: 'backgroundRunning', running: false, listed: false },
    ])
  })
})
