import { mkdirSync } from 'node:fs'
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
import { ACP_DRIVER } from './driver'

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
  it.each([DEVECO, { ...KILO, id: 'kilo~work' as AgentId }])(
    'times each $id request as tools finish and picks up a late final step',
    async (def) => {
      const home = await tempFolder('kettu-acp-steps-')
      const file = path.join(home, 'data', 'deveco', 'work.db')
      const { step, part } = database(file)
      const target = session(def.id)
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      onTestFinished(() => {
        vi.useRealTimers()
      })
      vi.setSystemTime(1000)
      const app = agent()
        .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }))
        .onRequest(methods.agent.session.new, () => ({ sessionId: 's' }))
        .onRequest(methods.agent.session.prompt, async (ctx) => {
          const done = (toolCallId: string) =>
            ctx.client.notify(methods.client.session.update, {
              sessionId: 's',
              update: { sessionUpdate: 'tool_call', toolCallId, title: 'Read', status: 'completed' },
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
          DEVECO_DB: 'work.db',
          KILO_DB: file,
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
