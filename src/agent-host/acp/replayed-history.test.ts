// Regression tests for ACP harnesses that replay prior conversation history via `session/update`
// before replying to `session/resume` or `session/fork` (GitHub #2742).

import {
  agent as v1Agent,
  methods as v1Methods,
  RequestError,
  type AgentContext,
  type SessionConfigOption,
  type SessionUpdate,
} from '@agentclientprotocol/sdk/unstable'
import {
  applyPatchInPlace,
  threadFromSnapshot,
  type AgentId,
  type Patch,
  type ThreadEntry,
  type ThreadState,
} from '@shared/thread'
import { describe, expect, it } from 'vitest'
import type { SessionTarget } from '../connection'
import { newTurnScope } from '../session-updates'
import { inProcessTransport, type AcpHooks } from './connection'
import { DualAcpConnection } from './negotiate'
import { isReplayedHistoryUpdate, replaysHistoryOn } from './replayed-history'

const CONFIG_OPTIONS: SessionConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'deepseek/deepseek-v4-pro',
    options: [{ value: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro' }],
  },
  {
    id: 'mode',
    name: 'Session Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'build',
    options: [
      { value: 'build', name: 'build' },
      { value: 'plan', name: 'plan' },
    ],
  },
]

function makeHooks(agentId: AgentId): AcpHooks {
  return {
    agentId,
    name: agentId,
    account: () => {},
    traffic: () => {},
    ignored: () => {},
    log: () => {},
  }
}

function makeTarget(agentId: AgentId, acpSessionId: string) {
  let thread: ThreadState = threadFromSnapshot({
    session: {
      id: `kettu-${acpSessionId}`,
      agentId,
      projectPath: '/repo',
      acpSessionId,
      status: 'ready',
      title: null,
      config: [
        {
          id: 'mode',
          name: 'Session Mode',
          category: 'mode',
          type: 'select',
          value: 'build',
          choices: [
            { value: 'build', name: 'build' },
            { value: 'plan', name: 'plan' },
          ],
        },
      ],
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
  const patches: Patch[] = []
  let seq = 0
  const scope = newTurnScope()
  const target: SessionTarget = {
    context: () => ({
      thread,
      replaying: false,
      cancelling: false,
      scope,
      now: 1_000,
      nextId: () => `e:${++seq}`,
      sessionIdFor: (id) => id,
    }),
    apply: (output) => {
      for (const patch of output.patches) {
        patches.push(patch)
        thread = applyPatchInPlace(thread, patch)
      }
    },
    requestPermission: async () => ({ optionId: 'allow' }),
    send: () => {},
    startMode: () => null,
  }
  return {
    target,
    patches,
    thread: () => thread,
    entries: (): ThreadEntry[] => thread.order.map((id) => thread.byId[id]!),
  }
}

function replayedUpdates(): SessionUpdate[] {
  return [
    {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'review', description: 'Review changes' }],
    },
    {
      sessionUpdate: 'user_message_chunk',
      messageId: 'u-1',
      content: { type: 'text', text: 'First user prompt' },
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'a-1',
      content: { type: 'text', text: 'First old reply' },
    },
    {
      sessionUpdate: 'user_message_chunk',
      messageId: 'u-2',
      content: { type: 'text', text: 'Second user prompt' },
    },
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'a-2',
      content: { type: 'text', text: 'Old reasoning' },
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-old-1',
      title: 'Read README.md',
      kind: 'read',
      status: 'pending',
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-old-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'README contents' } }],
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'a-2',
      content: { type: 'text', text: 'Second old reply' },
    },
    // DevEco replayMessage also mirrors debug-state markers and failed turns as agent chunks.
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'debug-state-p1',
      content: { type: 'text', text: 'Debug mode active: on fail' },
      _meta: { debugState: { state: 'set', condition: 'on fail' } },
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'a-err',
      content: { type: 'text', text: 'Previous API error' },
      _meta: { error: { name: 'APIError', statusCode: 500 } },
    },
    {
      sessionUpdate: 'plan',
      entries: [{ content: 'Old plan step', priority: 'medium', status: 'completed' }],
    },
  ]
}

function stateUpdates(): SessionUpdate[] {
  return [
    {
      sessionUpdate: 'config_option_update',
      configOptions: CONFIG_OPTIONS,
    },
    {
      sessionUpdate: 'current_mode_update',
      currentModeId: 'plan',
    },
    {
      sessionUpdate: 'usage_update',
      used: 1200,
      size: 64000,
    },
    {
      sessionUpdate: 'session_info_update',
      title: 'Restored session title',
    },
  ]
}

async function emitUpdates(
  client: AgentContext,
  sessionId: string,
  updates: readonly SessionUpdate[],
): Promise<void> {
  for (const update of updates) {
    await client.notify(v1Methods.client.session.update, { sessionId, update })
  }
}

function connectFakeAgent(
  agentId: AgentId,
  handlers: {
    onResume?: (sessionId: string, client: AgentContext, attempt: number) => Promise<void> | void
    onFork?: (
      sourceId: string,
      forkedId: string,
      client: AgentContext,
      attempt: number,
    ) => Promise<void> | void
    onPrompt?: (sessionId: string, text: string, client: AgentContext) => Promise<void> | void
  },
) {
  let resumeAttempts = 0
  let forkAttempts = 0
  const app = v1Agent({ name: agentId })
    .onRequest(v1Methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentInfo: { name: agentId, version: '0.3.1' },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {}, fork: {}, close: {} },
      },
    }))
    .onRequest(v1Methods.agent.session.resume, async (ctx) => {
      resumeAttempts++
      await handlers.onResume?.(ctx.params.sessionId, ctx.client, resumeAttempts)
      return { configOptions: CONFIG_OPTIONS }
    })
    .onRequest(v1Methods.agent.session.fork, async (ctx) => {
      forkAttempts++
      const forkedId = `fork-${forkAttempts}`
      await handlers.onFork?.(ctx.params.sessionId, forkedId, ctx.client, forkAttempts)
      return { sessionId: forkedId, configOptions: CONFIG_OPTIONS }
    })
    .onRequest(v1Methods.agent.session.prompt, async (ctx) => {
      const text = ctx.params.prompt
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
      await handlers.onPrompt?.(ctx.params.sessionId, text, ctx.client)
      return { stopReason: 'end_turn' as const }
    })
    .onRequest(v1Methods.agent.session.close, () => ({}))

  return DualAcpConnection.connect(inProcessTransport(app), makeHooks(agentId))
}

describe('replayed history filtering on session/resume and session/fork (#2742)', () => {
  it.each(['deveco', 'deveco~work'] as const)(
    'drops replayed history before %s session/resume answers, keeps state updates, and accepts post-resume replies',
    async (agentId) => {
      const conn = connectFakeAgent(agentId, {
        onResume: async (sessionId, client) => {
          await emitUpdates(client, sessionId, [...replayedUpdates(), ...stateUpdates()])
        },
        onPrompt: async (sessionId, _text, client) => {
          await emitUpdates(client, sessionId, [
            {
              sessionUpdate: 'agent_message_chunk',
              messageId: 'a-live',
              content: { type: 'text', text: 'Fresh live reply' },
            },
          ])
        },
      })
      try {
        await conn.initialize('1.0.0')
        await conn.resumeSession('s-1', '/repo')
        const state = makeTarget(agentId, 's-1')
        conn.register('s-1', state.target)

        expect(state.entries()).toEqual([])
        expect(state.thread().session.commands.map((c) => c.name)).toEqual(['review'])
        expect(state.thread().session.title).toBe('Restored session title')
        expect(state.thread().session.usage).toMatchObject({ used: 1200, size: 64000 })
        expect(state.thread().session.config.find((o) => o.id === 'model')?.value).toBe(
          'deepseek/deepseek-v4-pro',
        )
        expect(state.thread().session.config.find((o) => o.id === 'mode')?.value).toBe('plan')

        await conn.prompt('s-1', [{ type: 'text', text: 'Next turn' }])
        expect(state.entries()).toMatchObject([{ kind: 'agent', markdown: 'Fresh live reply' }])
      } finally {
        conn.close()
      }
    },
  )

  it('drops replayed history on deveco session/resume even when the target is already registered', async () => {
    const conn = connectFakeAgent('deveco', {
      onResume: async (sessionId, client) => {
        await emitUpdates(client, sessionId, replayedUpdates())
      },
      onPrompt: async (sessionId, _text, client) => {
        await emitUpdates(client, sessionId, [
          {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'a-live',
            content: { type: 'text', text: 'Post-resume reply' },
          },
        ])
      },
    })
    try {
      await conn.initialize('1.0.0')
      const state = makeTarget('deveco', 's-reg')
      conn.register('s-reg', state.target)

      await conn.resumeSession('s-reg', '/repo')
      expect(state.entries()).toEqual([])
      expect(state.thread().session.commands.map((c) => c.name)).toEqual(['review'])

      await conn.prompt('s-reg', [{ type: 'text', text: 'Next turn' }])
      expect(state.entries()).toMatchObject([{ kind: 'agent', markdown: 'Post-resume reply' }])
    } finally {
      conn.close()
    }
  })

  it.each(['kilo', 'gemini', 'antigravity', 'opencode'] as const)(
    'leaves %s session/resume updates untouched',
    async (agentId) => {
      const conn = connectFakeAgent(agentId, {
        onResume: async (sessionId, client) => {
          await emitUpdates(client, sessionId, replayedUpdates())
        },
      })
      try {
        await conn.initialize('1.0.0')
        await conn.resumeSession('s-other', '/repo')
        const state = makeTarget(agentId, 's-other')
        conn.register('s-other', state.target)

        expect(state.thread().session.commands.map((c) => c.name)).toEqual(['review'])
        expect(state.entries().map((entry) => entry.kind)).toEqual([
          'agent',
          'thought',
          'tool',
          'agent',
          'agent',
          'agent',
          'plan',
        ])
      } finally {
        conn.close()
      }
    },
  )

  it.each(['deveco', 'deveco~work', 'kilo', 'kilo~work'] as const)(
    'strips replayed history buffered under the new %s fork id while keeping commands and hidden collect unchanged',
    async (agentId) => {
      const conn = connectFakeAgent(agentId, {
        onFork: async (_sourceId, forkedId, client) => {
          await emitUpdates(client, forkedId, [...replayedUpdates(), ...stateUpdates()])
        },
        onPrompt: async (sessionId, text, client) => {
          await emitUpdates(client, sessionId, [
            {
              sessionUpdate: 'agent_message_chunk',
              messageId: `live-${sessionId}`,
              content: { type: 'text', text: `Live answer to ${text}` },
            },
          ])
        },
      })
      try {
        await conn.initialize('1.0.0')
        const forked = await conn.forkSession('s-src', '/repo')
        const state = makeTarget(agentId, forked.sessionId)
        conn.register(forked.sessionId, state.target)

        expect(state.entries()).toEqual([])
        expect(state.thread().session.commands.map((c) => c.name)).toEqual(['review'])
        expect(state.thread().session.title).toBe('Restored session title')
        expect(state.thread().session.usage).toMatchObject({ used: 1200, size: 64000 })
        expect(state.thread().session.config.find((o) => o.id === 'model')?.value).toBe(
          'deepseek/deepseek-v4-pro',
        )
        expect(state.thread().session.config.find((o) => o.id === 'mode')?.value).toBe('plan')

        await conn.prompt(forked.sessionId, [{ type: 'text', text: 'branch question' }])
        expect(state.entries()).toMatchObject([
          { kind: 'agent', markdown: 'Live answer to branch question' },
        ])

        // Hidden forks that run through collectors (side chat / summaries) keep returning only their own answer.
        const hiddenFork = await conn.forkSession('s-src', '/repo', { hidden: 'side' })
        const collected = await conn.collectWithUsage(hiddenFork.sessionId, 'summarize')
        expect(collected.texts).toEqual(['Live answer to summarize'])
      } finally {
        conn.close()
      }
    },
  )

  it.each(['gemini', 'opencode'] as const)(
    'leaves %s session/fork updates untouched',
    async (agentId) => {
      const conn = connectFakeAgent(agentId, {
        onFork: async (_sourceId, forkedId, client) => {
          await emitUpdates(client, forkedId, replayedUpdates())
        },
      })
      try {
        await conn.initialize('1.0.0')
        const forked = await conn.forkSession('s-src', '/repo')
        const state = makeTarget(agentId, forked.sessionId)
        conn.register(forked.sessionId, state.target)

        expect(state.thread().session.commands.map((c) => c.name)).toEqual(['review'])
        expect(state.entries().map((entry) => entry.kind)).toEqual([
          'agent',
          'thought',
          'tool',
          'agent',
          'agent',
          'agent',
          'plan',
        ])
      } finally {
        conn.close()
      }
    },
  )

  it('leaves no stale history and does not block later updates after a failed deveco session/resume', async () => {
    const conn = connectFakeAgent('deveco', {
      onResume: async (sessionId, client, attempt) => {
        if (attempt === 1) {
          await emitUpdates(client, sessionId, replayedUpdates())
          throw new RequestError(-32603, 'Temporary resume failure')
        }
        await emitUpdates(client, sessionId, [
          {
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'retry-ok', description: 'Recovered command' }],
          },
        ])
      },
      onPrompt: async (sessionId, _text, client) => {
        await emitUpdates(client, sessionId, [
          {
            sessionUpdate: 'agent_thought_chunk',
            messageId: 'live-after-fail',
            content: { type: 'text', text: 'Fresh thought' },
          },
          {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'live-after-fail',
            content: { type: 'text', text: 'Fresh reply after retry' },
          },
        ])
      },
    })
    try {
      await conn.initialize('1.0.0')
      await expect(conn.resumeSession('s-fail', '/repo')).rejects.toThrow(
        /Temporary resume failure/,
      )

      // Retry attaching the same session id: neither old history leaks nor new updates get blocked.
      await conn.resumeSession('s-fail', '/repo')
      const state = makeTarget('deveco', 's-fail')
      conn.register('s-fail', state.target)

      expect(state.entries()).toEqual([])
      expect(state.thread().session.commands.map((c) => c.name)).toEqual(['retry-ok'])

      await conn.prompt('s-fail', [{ type: 'text', text: 'Go on' }])
      expect(state.entries()).toMatchObject([
        { kind: 'thought', markdown: 'Fresh thought' },
        { kind: 'agent', markdown: 'Fresh reply after retry' },
      ])
    } finally {
      conn.close()
    }
  })
})

describe('replayed-history classification table', () => {
  it('matches deveco on resume+fork and kilo on fork only, including added accounts', () => {
    expect(replaysHistoryOn('deveco', 'resume')).toBe(true)
    expect(replaysHistoryOn('deveco', 'fork')).toBe(true)
    expect(replaysHistoryOn('deveco~work', 'resume')).toBe(true)
    expect(replaysHistoryOn('deveco~work', 'fork')).toBe(true)
    expect(replaysHistoryOn('kilo', 'resume')).toBe(false)
    expect(replaysHistoryOn('kilo', 'fork')).toBe(true)
    expect(replaysHistoryOn('kilo~team', 'resume')).toBe(false)
    expect(replaysHistoryOn('kilo~team', 'fork')).toBe(true)
    for (const id of [
      undefined,
      'opencode',
      'antigravity',
      'omp',
      'kimi',
      'claude-code',
      'codex',
      'gemini',
    ] as const) {
      expect(replaysHistoryOn(id, 'resume')).toBe(false)
      expect(replaysHistoryOn(id, 'fork')).toBe(false)
    }
  })

  it('classifies transcript history and keeps state updates and error notices', async () => {
    for (const update of replayedUpdates().filter(
      (item) => item.sessionUpdate !== 'available_commands_update',
    )) {
      expect(isReplayedHistoryUpdate(update)).toBe(true)
    }
    const errorNotice: SessionUpdate = {
      sessionUpdate: 'notice',
      severity: 'error',
      title: 'Attach failed',
    }
    const kept: SessionUpdate[] = [
      { sessionUpdate: 'available_commands_update', availableCommands: [] },
      ...stateUpdates(),
      errorNotice,
    ]
    for (const update of kept) {
      expect(isReplayedHistoryUpdate(update)).toBe(false)
    }

    const conn = connectFakeAgent('deveco', {
      onResume: async (sessionId, client) => {
        await emitUpdates(client, sessionId, [...replayedUpdates(), errorNotice])
      },
    })
    try {
      await conn.initialize('1.0.0')
      await conn.resumeSession('s-notice', '/repo')
      const state = makeTarget('deveco', 's-notice')
      conn.register('s-notice', state.target)
      expect(state.entries()).toMatchObject([
        { kind: 'notice', severity: 'error', title: 'Attach failed' },
      ])
    } finally {
      conn.close()
    }
  })
})
