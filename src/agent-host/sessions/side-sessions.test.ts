import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { threadEntries, threadFromSnapshot, type AgentId, type StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { PermissionRequest, PromptBlock, SessionOptions, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import type { SessionEvents } from './deps'

interface Sent {
  acpSessionId: string
  text: string
  end: (stopReason?: StopReason) => void
}

const MODE = {
  id: 'mode',
  name: 'Mode',
  category: 'mode' as const,
  type: 'select' as const,
  value: 'bypassPermissions',
  choices: ['default', 'read-only', 'bypassPermissions'].map((value) => ({ value, name: value })),
}

describe('side chats', () => {
  let tmpDir: string
  let projectDir: string
  let clock = 10_000
  const managers: SessionManager[] = []

  beforeEach(async () => {
    clock = 10_000
    tmpDir = await mkdtemp(path.join(tmpdir(), 'kettu-sides-'))
    projectDir = path.join(tmpDir, 'project')
    await mkdir(projectDir, { recursive: true })
  })

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      manager.shutdown()
      await manager.flush()
    }
    await rm(tmpDir, { recursive: true, force: true })
  })

  function harness(agentId: AgentId = 'claude-code', forks = true, mode = MODE) {
    const sent: Sent[] = []
    const targets = new Map<string, SessionTarget>()
    const summaries: SessionSummary[] = []
    let forked = 0
    type Fork = (from: string, cwd: string, options?: SessionOptions, point?: unknown) => unknown
    const forkSession = vi.fn<Fork>(async () => ({
      sessionId: `fork-${++forked}`,
      config: [structuredClone(mode)],
    }))
    const connection = {
      isClosed: false,
      closed: new Promise<void>(() => {}),
      register: (id: string, target: SessionTarget) => targets.set(id, target),
      unregister: () => {},
      newSession: async () => ({ sessionId: 'acp-main', config: [structuredClone(mode)] }),
      loadSession: async () => ({ config: [structuredClone(mode)] }),
      resumeSession: async () => ({ config: [structuredClone(mode)] }),
      setConfigOption: async (_id: string, _option: string, value: string) => [
        { ...structuredClone(mode), value },
      ],
      forkSession,
      sideQuestion: async () => ({ text: 'It parses the input.', synthetic: false }),
      prompt: (acpSessionId: string, blocks: PromptBlock[]) =>
        new Promise((resolve) => {
          sent.push({
            acpSessionId,
            text: blocks.map((block) => (block.type === 'text' ? block.text : '')).join(''),
            end: (stopReason = 'end_turn') => resolve({ stopReason, tokens: null, models: [] }),
          })
        }),
      cancel: vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined),
      closeSession: async () => {},
    }
    const runtime = {
      agentId,
      init: {
        capabilities: {
          loadSession: true,
          resumeSession: true,
          closeSession: true,
          forkSession: forks,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
      },
      connection,
    }
    const events = new Proxy({} as SessionEvents, {
      get: (_target, name) =>
        name === 'summary' ? (summary: SessionSummary) => summaries.push(summary) : () => {},
    })
    const file = sessionsFile(tmpDir, () => {})
    const sessions = new SessionManager({
      platform: 'darwin',
      agents: {
        has: (id: AgentId) => id === agentId,
        ids: () => [agentId],
        isDisabled: () => false,
        assertEnabled: () => {},
        runningConfig: () => null,
        sessionsChanged: () => {},
        restoreConfig: (_id: AgentId, config: unknown[]) => config,
        status: () => ({
          state: 'ready',
          registered: true,
          capabilities: runtime.init.capabilities,
          limits: [],
        }),
        whileOpening: (_id: AgentId, start: Promise<unknown>) => start,
        runtime: () => runtime,
        ensureReady: async () => runtime,
        name: () => 'Agent',
        signedIn: () => {},
        authRequired: () => {},
        hasContext: () => false,
        refreshLimits: async () => {},
      } as unknown as AgentManager,
      projects: {
        list: () => [],
        resolveDirectory: async (folder: string) => folder,
        add: async () => {},
      } as unknown as Projects,
      scratch: { contains: () => false } as unknown as ScratchFolders,
      file,
      returned: returnedFile(tmpDir, () => {}),
      portOpen: () => true,
      threads: null,
      git: () => null,
      settings: () => ({ startModes: {} }) as never,
      events,
      diagnostics: new Diagnostics(),
      reportsDir: path.join(tmpDir, 'reports'),
      now: () => clock,
    })
    managers.push(sessions)

    const ask = async (sessionId: string, text: string): Promise<Sent> => {
      const before = sent.length
      await sessions.prompt(sessionId, [{ type: 'text', text }], 'p1')
      await vi.waitFor(() => expect(sent.length).toBe(before + 1))
      return sent[before]!
    }
    const entries = async (sessionId: string) =>
      threadEntries(threadFromSnapshot(await sessions.snapshot(sessionId)))
    const idle = (sessionId: string): Promise<void> =>
      vi.waitFor(() => expect(sessions.summary(sessionId).status).toBe('ready'))
    /** A session whose first turn runs: its agent answered and goes on. */
    const running = async () => {
      const main = await sessions.create({ agentId, projectPath: projectDir })
      const turn = await ask(main.id, 'Fix the parser')
      return { id: main.id, turn }
    }
    return {
      sessions,
      sent,
      targets,
      summaries,
      forkSession,
      file,
      ask,
      entries,
      idle,
      running,
      connection,
    }
  }

  const request = (over: Partial<PermissionRequest>): PermissionRequest => ({
    toolCallId: 'call-1',
    toolEntryId: 'tool-call-1',
    output: { patches: [], effects: [] },
    options: [
      { id: 'yes', name: 'Allow', kind: 'allow_once' },
      { id: 'no', name: 'Reject', kind: 'reject_once' },
    ],
    ...over,
  })

  it('opens one blank side chat that no list shows and that forks nothing yet', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    expect(side.side).toEqual({ of: main.id, access: 'read', readAt: null })
    expect((await h.sessions.sides.open(main.id)).id).toBe(side.id)
    expect(h.forkSession).not.toHaveBeenCalled()

    expect(h.sessions.list().map(({ id }) => id)).toEqual([main.id])
    expect(h.sessions.toolSessions(projectDir).map(({ id }) => id)).toEqual([main.id])
    const list = h.sessions.sides.list(main.id)
    expect(list).toMatchObject({ way: 'cached', readOnly: true, rereads: null })
    expect(list.sides.map(({ id }) => id)).toEqual([side.id])
    // A side chat has none of its own.
    expect(h.sessions.sides.list(side.id).way).toBe('none')
    await expect(h.sessions.sides.open(side.id)).rejects.toThrow()
  })

  it.each([
    ['a workflow step', { origin: 'task', stepAllowedPaths: ['src/**'] }],
    ['a routine', { origin: 'routine', permissionPolicy: { source: 'explicit', level: 'auto' } }],
    [
      'a Bot work session',
      { origin: 'bot_work', bot: { botId: 'bot', role: 'work', visibility: 'project' } },
    ],
    ['a session started by a Bot', { origin: 'user', startedBy: 'bot-main' }],
    [
      'a remote dispatch',
      { origin: 'user', remoteStartedBy: { hostId: 'host', sessionId: 'caller' } },
    ],
  ] satisfies [string, Partial<SessionRecord>][])(
    'opens a read-only side chat for %s',
    async (_, fields) => {
      const h = harness()
      const main = await h.running()
      Object.assign(h.sessions.toolRecord(main.id)!, fields)
      expect(h.sessions.sides.list(main.id).way).not.toBe('none')
      const side = await h.sessions.sides.open(main.id)
      expect(side.side).toMatchObject({ of: main.id, access: 'read' })
      const record = h.sessions.toolRecord(side.id)!
      expect(record.origin).toBe('user')
      for (const key of ['permissionPolicy', 'stepAllowedPaths', 'startedBy', 'remoteStartedBy']) {
        expect(record).not.toHaveProperty(key)
      }
    },
  )

  it('keeps subagents out of side chats', async () => {
    const h = harness()
    const main = await h.running()
    h.sessions.toolRecord(main.id)!.origin = 'subagent'
    expect(h.sessions.sides.list(main.id).way).toBe('none')
    await expect(h.sessions.sides.open(main.id)).rejects.toThrow()
  })

  it('answers a Bot main chat through side questions without opening a side session', async () => {
    const h = harness()
    const main = await h.running()
    const record = h.sessions.toolRecord(main.id)!
    record.origin = 'bot_main'
    record.bot = { botId: 'bot', role: 'main' }
    expect(h.sessions.sides.list(main.id).way).toBe('none')
    await expect(h.sessions.sides.open(main.id)).rejects.toThrow()
    h.sessions.assertUserWritable(main.id)
    await h.sessions.sideAsk(main.id, 'What does it do?', null, null)
    await vi.waitFor(async () => {
      const { session } = await h.sessions.open(main.id)
      expect(session.sideChat?.entries[0]).toMatchObject({
        status: 'answered',
        answer: 'It parses the input.',
      })
    })
  })

  it('forks a running session with the first question and leaves that session alone', async () => {
    const h = harness()
    const main = await h.running()
    const before = await h.entries(main.id)
    const side = await h.sessions.sides.open(main.id)
    clock = 20_000
    const question = await h.ask(side.id, 'Why this approach?')

    expect(h.forkSession).toHaveBeenCalledTimes(1)
    const [from, , options, point] = h.forkSession.mock.calls[0]!
    expect(from).toBe('acp-main')
    expect(point).toBeUndefined()
    expect(options?.watchTools).toBe(true)
    expect(question.acpSessionId).toBe('fork-1')
    expect(question.text).toMatch(/^You are in a side chat now/)
    expect(question.text.endsWith('Why this approach?')).toBe(true)

    expect(h.sessions.summary(main.id).status).toBe('running')
    expect(await h.entries(main.id)).toEqual(before)
    expect(h.sessions.summary(side.id).side?.readAt).toBe(20_000)
    const [asked] = await h.entries(side.id)
    expect(asked).toMatchObject({ kind: 'user', read: { at: 20_000 } })
    // What the user wrote is all that shows.
    expect(JSON.stringify(asked)).not.toContain('You are in a side chat')
  })

  it('brings what the main conversation went on to with the next question', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'First')).end()
    await h.idle(side.id)

    main.turn.end()
    await h.idle(main.id)
    await h.ask(main.id, 'Now the lexer')
    clock = 30_000
    const next = await h.ask(side.id, 'Second')
    expect(h.forkSession).toHaveBeenCalledTimes(1)
    expect(next.acpSessionId).toBe('fork-1')
    expect(next.text).toContain('<main_conversation>')
    expect(next.text).toContain('Now the lexer')
    expect(next.text).not.toContain('You are in a side chat now')
    const asked = (await h.entries(side.id)).filter((entry) => entry.kind === 'user')
    expect(asked[1]).toMatchObject({ read: { at: 30_000, turns: 1 } })
    next.end()
    await h.idle(side.id)

    // Nothing new, so nothing is sent again.
    main.turn.end()
    const third = await h.ask(side.id, 'Third')
    expect(third.text).not.toContain('Fix the parser')
  })

  it('stops what changes things before it runs, until the user allows changes', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'Look around')).end()
    await h.idle(side.id)
    const target = h.targets.get('fork-1')!
    const { signal } = new AbortController()
    const before = (over: Partial<PermissionRequest>) => target.beforeTool!(request(over), signal)

    expect(target.hasToolPlugins!()).toBe(true)
    expect(await before({ toolName: 'Read' })).toBeNull()
    // A read-only classification never grants approval on the user's behalf.
    expect(await before({ toolName: 'WebFetch' })).toBeNull()
    expect(await before({ toolName: 'Write' })).toMatchObject({ stop: expect.any(String) })
    expect(await before({ toolName: 'SomethingNew' })).toMatchObject({ stop: expect.any(String) })
    expect(await before({ toolName: 'Agent', isolated: true })).toHaveProperty('stop')
    // The session itself is not held to anything.
    expect(h.targets.get('acp-main')!.hasToolPlugins!()).toBe(false)

    await h.sessions.sides.setAccess(side.id, 'follow')
    expect(target.hasToolPlugins!()).toBe(false)
    const next = await h.ask(side.id, 'Change it')
    expect(next.text).toContain('The user changed what this side chat may do')
  })

<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  it('requires explicit access to lift read-only while a side chat answers', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    const question = await h.ask(side.id, 'Inspect this file')
    const target = h.targets.get(question.acpSessionId)!
    const { signal } = new AbortController()
    const write = () => target.beforeTool!(request({ toolName: 'Write' }), signal)

    await expect(h.sessions.sides.keep(side.id)).rejects.toMatchObject({ code: 'restricted' })
    expect(h.sessions.summary(side.id).side).toMatchObject({ of: main.id, access: 'read' })
    expect(target.hasToolPlugins!()).toBe(true)
    expect(await write()).toHaveProperty('stop')

    await h.sessions.sides.setAccess(side.id, 'follow')
    const kept = await h.sessions.sides.keep(side.id)
    expect(kept.parentId).toBeNull()
    expect(kept.side ?? null).toBeNull()
    expect(target.hasToolPlugins!()).toBe(false)
    expect(await write()).toBeNull()
    question.end()
  })

=======
  async function followingChat(agent: AgentId, initial: string, choices: string[]) {
    const mode = {
      ...MODE,
      value: initial,
      choices: choices.map((value) => ({ value, name: value })),
    }
    const h = harness(agent, true, mode)
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    await h.sessions.sides.setAccess(side.id, 'follow')
    ;(await h.ask(side.id, 'First')).end()
    await h.idle(side.id)
    main.turn.end()
    await h.idle(main.id)
    const target = h.targets.get('fork-1')!
    const current = () => target.context().thread.session.config.find((o) => o.id === 'mode')?.value
    expect(current()).toBe(initial)
    const setMain = (agentId: AgentId, value: string) => {
      h.sessions.toolRecord(main.id)!.agentId = agentId
      const config = [{ ...mode, value, choices: [{ value, name: value }] }]
      h.targets.get('acp-main')!.apply({
        patches: [{ op: 'session.update', changes: { agentId, config } }],
        effects: [],
      })
    }
    const attempt = async (text: string) => {
      const before = h.sent.length
      await h.sessions.prompt(side.id, [{ type: 'text', text }], 'p1')
      await vi.waitFor(() => {
        expect(h.sent.length > before || target.context().thread.session.error).toBeTruthy()
      })
      return h.sent[before]
    }
    const follow = async (agentId: AgentId, value: string) => {
      setMain(agentId, value)
      const sent = await attempt('Continue')
      expect(target.context().thread.session.error).toBeNull()
      sent!.end()
      await h.idle(side.id)
    }
    const blocked = async (agentId: AgentId, value: string, text: string) => {
      setMain(agentId, value)
      expect(await attempt(text)).toBeUndefined()
      expect(target.context().thread.session.error?.message).toBeTruthy()
    }
    return { h, main, side, target, current, follow, blocked }
  }

  const fullClaude = () =>
    followingChat('claude-code', 'bypassPermissions', ['default', 'bypassPermissions'])

  it.each(['auto', 'yolo'])('follows Kimi %s in an existing Claude chat', async (mode) => {
    const { current, follow } = await followingChat('claude-code', 'default', [
      'default',
      'bypassPermissions',
    ])
    await follow('kimi', mode)
    expect(current()).toBe('bypassPermissions')
  })

  it('stops before sending when a Claude chat cannot follow a narrower mode', async () => {
    const { blocked } = await followingChat('claude-code', 'bypassPermissions', [
      'bypassPermissions',
    ])
    await blocked('claude-code', 'default', 'Continue')
  })

  it('tightens a running Claude chat but leaves upgrades for the next turn', async () => {
    const { h, main, side, current } = await fullClaude()
    const turn = await h.ask(side.id, 'Continue')
    const change = vi.spyOn(h.connection, 'setConfigOption')
    await h.sessions.setConfigOption(main.id, 'mode', 'default')
    expect(change).toHaveBeenCalledWith(turn.acpSessionId, 'mode', 'default')
    expect(current()).toBe('default')
    expect(h.sessions.summary(side.id).status).toBe('running')
    await h.sessions.setConfigOption(main.id, 'mode', 'bypassPermissions')
    expect(change).not.toHaveBeenCalledWith(turn.acpSessionId, 'mode', 'bypassPermissions')
    expect(current()).toBe('default')
    expect(h.sessions.summary(side.id).status).toBe('running')
    turn.end()
    await h.idle(side.id)
    const next = await h.ask(side.id, 'Next')
    expect(current()).toBe('bypassPermissions')
    next.end()
  })

  it('stops a running Claude chat when it cannot switch to the stricter mode', async () => {
    const { h, main, side, target } = await fullClaude()
    const turn = await h.ask(side.id, 'Continue')
    const set = h.connection.setConfigOption
    vi.spyOn(h.connection, 'setConfigOption').mockImplementation(async (id, key, value) => {
      if (id === turn.acpSessionId) throw new Error('Mode change unavailable')
      return set(id, key, value)
    })
    const stop = h.connection.cancel.mockImplementation(async () => {
      turn.end('cancelled')
    })
    await h.sessions.setConfigOption(main.id, 'mode', 'default')
    expect(stop).toHaveBeenCalledWith(turn.acpSessionId)
    await h.idle(side.id)
    await vi.waitFor(async () => {
      const notices = (await h.entries(side.id)).filter((entry) => entry.kind === 'notice')
      const reason = target.context().thread.session.error?.message || notices.at(-1)?.description
      expect(reason).toBeTruthy()
    })
  })

  it('holds writes while a running Claude chat takes a mode reported by its parent', async () => {
    const { h, main, side, target, current } = await fullClaude()
    const turn = await h.ask(side.id, 'Continue')
    const gate = Promise.withResolvers<void>()
    const set = h.connection.setConfigOption
    vi.spyOn(h.connection, 'setConfigOption').mockImplementation(async (...args) => {
      await gate.promise
      return set(...args)
    })
    h.targets.get('acp-main')!.apply({
      patches: [{ op: 'session.update', changes: { config: [{ ...MODE, value: 'default' }] } }],
      effects: [],
    })
    const { signal } = new AbortController()
    try {
      expect(target.hasToolPlugins!()).toBe(true)
      expect(h.sessions.sides.looksOnly(main.id)).toBe(false)
      const write = await target.beforeTool!(request({ toolName: 'Write' }), signal)
      expect(write).toHaveProperty('stop')
    } finally {
      gate.resolve()
    }
    await vi.waitFor(() => {
      expect(current()).toBe('default')
      expect(target.hasToolPlugins!()).toBe(false)
    })
    turn.end()
  })

  it('holds a following Claude chat to read-only after a Codex handoff', async () => {
    const { h, side, target, current, follow } = await followingChat('claude-code', 'acceptEdits', [
      'default',
      'acceptEdits',
    ])
    await follow('codex', 'read-only')
    const { signal } = new AbortController()
    expect(h.sessions.summary(side.id).side?.access).toBe('follow')
    expect(current()).toBe('default')
    expect(h.sessions.sides.looksOnly(side.id)).toBe(true)
    expect(h.sent.at(-1)?.text).toContain('This side chat may only look')
    expect(target.hasToolPlugins!()).toBe(true)
    expect(await target.beforeTool!(request({ toolName: 'Write' }), signal)).toHaveProperty('stop')
    expect(await target.beforeTool!(request({ toolName: 'Read' }), signal)).toBeNull()
  })

  it('follows the closest supported level and restores full access when selected', async () => {
    const { target, current, follow } = await followingChat('claude-code', 'acceptEdits', [
      'default',
      'acceptEdits',
      'bypassPermissions',
    ])
    await follow('claude-code', 'default')
    expect(current()).toBe('default')
    await follow('codex', 'agent')
    expect(current()).toBe('acceptEdits')
    await follow('codex', 'read-only')
    expect(target.hasToolPlugins!()).toBe(true)
    await follow('codex', 'agent-full-access')
    expect(current()).toBe('bypassPermissions')
    expect(target.hasToolPlugins!()).toBe(false)
  })

  it('keeps native OpenCode behavior when following Full access', async () => {
    const { current, follow } = await followingChat('opencode', 'build', ['build', 'plan'])
    await follow('codex', 'agent-full-access')
    expect(current()).toBe('build')
  })

  it.each(['Continue', '/review'])(
    'stops an OpenCode chat that cannot follow read-only before sending %s',
    async (text) => {
      const { current, blocked } = await followingChat('opencode', 'build', ['build', 'plan'])
      await blocked('codex', 'read-only', text)
      expect(current()).toBe('build')
    },
  )

>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
  it('keeps Codex in its read-only mode and refuses what it asks for', async () => {
    const h = harness('codex')
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    const question = await h.ask(side.id, 'Look around')
    expect(h.forkSession.mock.calls[0]![2]?.initialMode).toBe('read-only')
    const target = h.targets.get('fork-1')!
    const { signal } = new AbortController()
    const answer = await target.requestPermission(request({}), signal)
    expect(answer).toMatchObject({ optionId: 'no' })
    question.end()
  })

  it('shows a fork that fails instead of asking without the conversation', async () => {
    const h = harness()
    const main = await h.running()
    h.forkSession.mockRejectedValueOnce(new Error('broken'))
    const side = await h.sessions.sides.open(main.id)
    await h.sessions.prompt(side.id, [{ type: 'text', text: 'Why?' }], 'p1')
    await vi.waitFor(() => expect(h.sessions.summary(side.id).status).toBe('failed'))
    expect(h.sent).toHaveLength(1)
  })

  it('goes with its session and comes back after a restart', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'Why?')).end()
    await h.idle(side.id)
    await h.sessions.sides.mark(side.id, { entryId: 'm1', start: 2, end: 9 })
    await h.sessions.flush()
    const stored = (await h.file.load()).sessions.find(({ id }) => id === side.id)
    expect(stored?.side).toMatchObject({
      of: main.id,
      access: 'read',
      told: 'read',
      passages: [{ entryId: 'm1', start: 2, end: 9 }],
    })

    main.turn.end()
    await h.idle(main.id)
    await h.sessions.delete(main.id)
    expect(h.sessions.has(side.id)).toBe(false)
  })

  it('lists one that was kept as a session of its own', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'Why?')).end()
    await h.idle(side.id)
    const kept = await h.sessions.sides.keep(side.id)
    expect(kept.side ?? null).toBeNull()
    expect(kept.parentId).toBeNull()
    expect(h.sessions.list().map(({ id }) => id)).toContain(side.id)
    expect(h.sessions.sides.list(main.id).sides).toEqual([])
    const next = await h.ask(side.id, 'Go on')
    expect(next.text).toBe('Go on')
  })

  it('starts a listed session with the conversation for an agent that cannot fork', async () => {
    const h = harness('gemini', false)
    const main = await h.running()
    expect(h.sessions.sides.list(main.id)).toMatchObject({ way: 'separate', readOnly: false })
    const apart = await h.sessions.sides.apart(main.id)
    expect(apart.side ?? null).toBeNull()
    const notice = (await h.entries(apart.id)).at(-1)
    expect(notice).toMatchObject({
      kind: 'notice',
      title: expect.any(String),
      titleTemplate: { key: 'notice.sideApart.title' },
      description: expect.any(String),
      descriptionTemplate: { key: 'notice.sideApart.description' },
    })
    expect(notice).not.toHaveProperty('noticeCopy')
    const first = await h.ask(apart.id, 'Why?')
    expect(first.text).toContain('Fix the parser')
    expect(h.sessions.list().map(({ id }) => id)).toContain(apart.id)
  })
})
