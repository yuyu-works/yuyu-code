import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { agent, methods } from '@agentclientprotocol/sdk/unstable'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { applyPatches, threadFromSnapshot, type AgentId } from '@shared/thread'
import { DEVECO } from '../agents/deveco'
import { KILO } from '../agents/kilo'
import { newTurnScope, type MapperOutput } from '../session-updates'
import { tempFolder } from '../testing/temp'
import { inProcessTransport } from './connection'
import { AcpMetrics } from './acp-metrics'
import { ACP_DRIVER } from './driver'
import { OpenCodeRequestLog } from './opencode-log'

function database(file: string) {
  mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  onTestFinished(() => db.close())
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, time_created INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part (id INTEGER PRIMARY KEY, session_id TEXT, message_id TEXT, data TEXT);
    CREATE INDEX messages ON message(session_id, time_created);
    CREATE INDEX parts ON part(message_id);
    INSERT INTO session VALUES ('s', 1000), ('child', 1000);
  `)
  const message = db.prepare('INSERT OR REPLACE INTO message VALUES (?, ?, ?, ?)')
  const part = db.prepare('INSERT INTO part (session_id, message_id, data) VALUES (?, ?, ?)')
  return {
    db,
    step(id: string, created: number, completed: number | null, extra = {}, session = 's') {
      const data = {
        role: 'assistant',
        time: { created, completed },
        tokens: { input: 800, output: 100, reasoning: 20, cache: { read: 50, write: 10 } },
        ...extra,
      }
      message.run(id, session, Math.max(1000, created), JSON.stringify(data))
    },
    part(id: string, data: unknown) {
      part.run('s', id, JSON.stringify(data))
    },
  }
}

function clock() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(1000)
}

function session(agentId: AgentId) {
  let thread = threadFromSnapshot({
    session: {
      id: 'local',
      agentId,
      projectPath: '/repo',
      acpSessionId: 's',
      status: 'running',
      title: null,
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: 1000,
      turnStartUsed: null,
      createdAt: 1000,
      updatedAt: 1000,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
    },
    seq: 0,
    entries: [],
  })
  const scope = newTurnScope()
  let seq = 0
  return {
    context: () => ({
      thread,
      scope,
      now: Date.now(),
      nextId: () => `e:${++seq}`,
      sessionIdFor: () => null,
      replaying: false,
      cancelling: false,
    }),
    apply: ({ patches }: MapperOutput) => {
      thread = applyPatches(thread, patches)
    },
    requestPermission: async () => 'cancelled' as const,
    send: () => {},
    startMode: () => null,
    view: () => thread.session,
  }
}

describe('OpenCode request timing over ACP', () => {
  it.each([DEVECO, KILO])(
    'times each $id request as tools finish and picks up a late final step',
    async (def) => {
      const home = await tempFolder('kettu-acp-steps-')
      const file = path.join(home, 'data', def.id, 'work.db')
      const { step, part } = database(file)
      const target = session(def.id === 'kilo' ? 'kilo~work' : def.id)
      clock()
      const app = agent()
        .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }))
        .onRequest(methods.agent.session.new, () => ({ sessionId: 's' }))
        .onRequest(methods.agent.session.prompt, async (ctx) => {
          const done = (toolCallId: string) =>
            ctx.client.notify(methods.client.session.update, {
              sessionId: 's',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId,
                title: 'Read',
                status: 'completed',
              },
            })
          vi.setSystemTime(33_000)
          step('a', 1000, 33_000)
          part('a', { type: 'tool', state: { time: { start: 3000, end: 33_000 } } })
          part('a', { type: 'tool', state: { time: { start: 2500, end: 12_000 } } })
          await done('tool-1')
          await vi.waitFor(() => expect(target.view().speed?.turn.requests).toBe(1))
          expect(target.view().speed?.last).toMatchObject({
            tokens: 120,
            ms: 2000,
            firstTokenMs: null,
          })
          vi.setSystemTime(40_000)
          step('b', 33_000, 40_000)
          part('b', { type: 'reasoning', time: { start: 33_400, end: 34_000 } })
          part('b', { type: 'text', time: { start: 34_000, end: 35_000 } })
          part('b', { type: 'tool', state: { time: { start: 36_000, end: 40_000 } } })
          await done('tool-2')
          await vi.waitFor(() => expect(target.view().speed?.turn.requests).toBe(2))
          expect(target.view().speed?.last).toMatchObject({
            ms: 3000,
            firstTokenMs: 400,
            streamedTokens: 120,
          })
          vi.setSystemTime(44_000)
          step('c', 40_000, null)
          part('c', { type: 'text', time: { start: 41_000, end: 44_000 } })
          return {
            stopReason: 'end_turn',
            usage: { inputTokens: 800, outputTokens: 120, totalTokens: 920 },
          }
        })
      const connection = ACP_DRIVER.connect(inProcessTransport(app), {
        def,
        hooks: { account: () => {}, traffic: () => {}, ignored: () => {}, log: () => {} },
        env: {
          HOME: home,
          USERPROFILE: home,
          XDG_DATA_HOME: 'data',
          ...(def.id === 'deveco' ? { DEVECO_DB: 'work.db' } : { KILO_DB: file }),
        },
        platform: process.platform,
      })
      try {
        await connection.initialize('1.0.0')
        await connection.newSession('/repo')
        connection.register('s', target)
        await connection.prompt('s', [{ type: 'text', text: 'go' }])
        await vi.advanceTimersByTimeAsync(100)
        step('c', 40_000, 44_000)
        await vi.advanceTimersByTimeAsync(200)
        expect(target.view().speed).toMatchObject({
          last: { tokens: 120, ms: 4000, firstTokenMs: 1000, streamedTokens: 100 },
          recent: [{ rate: 60 }, { rate: 40 }, { rate: 30 }],
          turn: { since: 1000, tokens: 360, requests: 3, ms: 9000 },
        })
        expect(target.view().lastRequest).toEqual({
          at: 40_000,
          input: 800,
          output: 120,
          cacheRead: 50,
          cacheWrite: 10,
          ms: 4000,
        })
      } finally {
        connection.close()
      }
    },
  )
})

async function fixture() {
  const home = await tempFolder('kettu-step-log-')
  const file = path.join(home, 'steps.db')
  const log = new OpenCodeRequestLog(file)
  return { ...database(file), log }
}

describe('the OpenCode request log', () => {
  it.each(['missing', 'complete', 'tool only'])(
    'uses the final ACP reply only when the log ends at a tool (%s)',
    async (final) => {
      const { log, step, part } = await fixture()
      clock()
      const target = session('kilo')
      const metrics = new AcpMetrics({ target: () => target, log })
      metrics.onPromptStart('s')
      metrics.onToolState('s', 'read', false)
      step('tool', 1000, 4000)
      part('tool', { type: 'tool', state: { time: { start: 3000, end: 4000 } } })
      vi.setSystemTime(4000)
      metrics.onToolState('s', 'read', true)
      await vi.advanceTimersByTimeAsync(0)
      expect(target.view().lastRequest?.at).toBe(1000)
      vi.setSystemTime(5000)
      metrics.onOutput('s', false, final === 'tool only' ? '' : 'Done')
      if (final === 'complete') step('reply', 4100, 6000)
      vi.setSystemTime(6000)
      metrics.onPromptEnd('s', 'end_turn', {
        input: 500,
        output: 80,
        thought: null,
        cacheRead: 200,
        cacheWrite: 0,
        total: 780,
      })
      await vi.advanceTimersByTimeAsync(300)
      expect(target.view().lastRequest).toMatchObject(
        final === 'missing'
          ? { at: 4000, input: 500, output: 80, cacheRead: 200 }
          : { at: final === 'complete' ? 4100 : 1000, output: 120, cacheRead: 50 },
      )
      expect(target.view().speed?.turn.requests).toBe(final === 'complete' ? 2 : 1)
      metrics.stop()
    },
  )

  it('retries a step still being written after its tool finished', async () => {
    const { log, step } = await fixture()
    clock()
    const target = session('deveco')
    const metrics = new AcpMetrics({ target: () => target, log })
    metrics.onPromptStart('s')
    step('a', 1000, null)
    metrics.onToolState('s', 't', true)
    await vi.advanceTimersByTimeAsync(100)
    step('a', 1000, 3000)
    await vi.advanceTimersByTimeAsync(200)
    expect(target.view().speed?.turn).toMatchObject({ requests: 1, ms: 2000 })
    metrics.stop()
  })

  it('keeps looking for the final step after catching up on a tool at turn end', async () => {
    const { log, step, part } = await fixture()
    clock()
    const target = session('deveco')
    const metrics = new AcpMetrics({ target: () => target, log })
    metrics.onPromptStart('s')
    metrics.onToolState('s', 'tool', false)
    step('a', 1000, 4000)
    part('a', { type: 'tool', state: { time: { start: 3000 } } })
    vi.setSystemTime(6000)
    metrics.onPromptEnd('s', 'end_turn', null)
    await vi.advanceTimersByTimeAsync(100)
    expect(target.view().speed?.turn.requests).toBe(1)
    metrics.onPromptStart('s')
    step('b', 4000, 6000)
    step('next', 6100, 8100)
    await vi.advanceTimersByTimeAsync(200)
    expect(target.view().speed?.turn).toMatchObject({ requests: 2, tokens: 240, ms: 4000 })
    expect(target.view().lastRequest?.at).toBe(4000)
    expect(await log.read('s', '/repo', 6100)).toHaveLength(1)
    metrics.stop()
  })

  it('skips other turns, copies, children, failed, aborted and summary messages', async () => {
    const { db, log, step, part } = await fixture()
    step('copied', 500, 1200)
    step('previous', 1500, 2100)
    step('failed', 2000, 3000, { error: { name: 'APIError' } })
    step('stopped', 2000, 3000, { error: { name: 'MessageAbortedError' } })
    step('unfinished', 2000, null)
    step('summary', 2000, 3000, { summary: true })
    step('user', 2000, 3000, { role: 'user' })
    step('child', 2000, 3000, {}, 'child')
    db.exec(`INSERT INTO message VALUES ('bad', 's', 2000, '{');
             INSERT INTO part (session_id, message_id, data) VALUES ('s', 'a', '{')`)
    step('a', 5000, 8000)
    part('a', { type: 'tool', state: { status: 'pending' } })
    step('b', 2000, 4900)
    part('b', { type: 'reasoning', time: { start: 2200, end: 4200 } })
    part('b', { type: 'text', time: { start: 2100, end: 3200 } })
    const read = (since: number) => log.read('s', '/repo', since)
    expect(await read(2000)).toMatchObject([
      { request: { at: 2000 }, sample: { firstTokenMs: 100, ms: 2200, streamedTokens: 120 } },
      { request: { at: 5000 }, sample: { firstTokenMs: null, ms: 3000 } },
    ])
    expect(await read(2000)).toEqual([])
    log.forget('s')
    expect((await read(0))?.map((r) => r.request.at)).toEqual([1500, 2000, 5000])
    expect(await log.read('absent', '/repo', 0)).toBeNull()
  })

  it('does not create a database or read unrelated layouts', async () => {
    const home = await tempFolder('kettu-no-steps-')
    const file = path.join(home, 'missing.db')
    const log = new OpenCodeRequestLog(file)
    expect(await log.read('s', '/repo', 0)).toBeNull()
    expect(existsSync(file)).toBe(false)
    const db = new DatabaseSync(file)
    try {
      expect(await log.read('s', '/repo', 0)).toBeNull()
      db.exec(`CREATE TABLE session (id TEXT); INSERT INTO session VALUES ('s');
               CREATE TABLE message (id TEXT); CREATE TABLE part (id TEXT)`)
      expect(await log.read('s', '/repo', 0)).toBeNull()
    } finally {
      db.close()
    }
  })

  it('returns promptly under an exclusive lock and retries the same request', async (ctx) => {
    const { db, log, step } = await fixture()
    step('a', 1000, 3000)
    db.exec('BEGIN EXCLUSIVE')
    const start = performance.now()
    const locked = await log.read('s', '/repo', 1000)
    const elapsed = performance.now() - start
    db.exec('ROLLBACK')
    await ctx.annotate(`Locked read took ${elapsed.toFixed(2)} ms`)
    expect(locked).toEqual([])
    expect(await log.read('s', '/repo', 1000)).toHaveLength(1)
  }, 500)

  it('bounds a read and makes progress past the first batch', async () => {
    const { db, log, step } = await fixture()
    db.exec('BEGIN')
    for (let i = 0; i < 501; i++) step(String(i), 1000 + i, 2000 + i)
    db.exec('COMMIT')
    const first = await log.read('s', '/repo', 1000)
    expect(first!.length).toBeLessThan(501)
    const second = await log.read('s', '/repo', 1000)
    expect(second![0]!.request.at).toBe(1000 + first!.length)
  })
})
