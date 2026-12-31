import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import {
  threadEntries,
  threadFromSnapshot,
  type AgentId,
  type ConfigOption,
  type SessionProviderView,
  type StopReason,
} from '@shared/thread'
import type { AgentOptionsStore } from '../agent-options'
import type { AgentManager } from '../agents'
import type { PermissionRequest, PromptBlock, SessionOptions, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import type { SessionEvents } from './deps'

interface Sent<Result = StopReason> {
  agentId: AgentId
  acpSessionId: string
  model: string | null
  mode: string | null
  text: string
  end: (result?: Result) => void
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
            agentId,
            acpSessionId,
            model: null,
            mode: MODE.value,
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
    expect(side.side).toEqual({
      of: main.id,
      access: 'read',
      readAt: null,
      readOnly: true,
      canAsk: true,
    })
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
    // A read-only side chat still respects the normal web permission prompt.
    const look = { kind: 'tool', id: 'tool-call-1', title: 'Fetch', toolKind: 'fetch' } as const
    const entry = { ...look, content: [], locations: [] } as never
    const web = request({ output: { patches: [{ op: 'entry.add', entry }], effects: [] } })
    void target.requestPermission({ ...web, mustAsk: true }, signal)
    expect(h.sessions.summary(side.id).permissionCount).toBe(1)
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

  it('lists one that was kept as a session of its own and sends a one-shot standalone notice', async () => {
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
    expect(next.text).toContain('no longer a side chat')
    expect(next.text).toContain('earlier read-only and side-chat restrictions no longer apply')
    expect(next.text.endsWith('Go on')).toBe(true)
    next.end()
    await h.idle(side.id)
    const later = await h.ask(side.id, 'Follow up')
    expect(later.text).toBe('Follow up')
  })

  it('still sends the standalone notice when setAccess(follow) precedes keep() before any turn', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'Read only turn')).end()
    await h.idle(side.id)
    await h.sessions.sides.setAccess(side.id, 'follow')
    await h.sessions.sides.keep(side.id)
    const next = await h.ask(side.id, 'Edit now')
    expect(next.text).toContain('no longer a side chat')
    expect(next.text.endsWith('Edit now')).toBe(true)
  })

  it('sends no standalone notice when keeping a blank side chat before its first turn', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    await h.sessions.sides.keep(side.id)
    const first = await h.ask(side.id, 'Fresh start')
    expect(first.text).toBe('Fresh start')
  })

  it('persists sideKept across restarts and preserves it past slash commands', async () => {
    const h = harness()
    const main = await h.running()
    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'Look first')).end()
    await h.idle(side.id)
    await h.sessions.sides.keep(side.id)
    await h.sessions.flush()
    const stored = (await h.file.load()).sessions.find(({ id }) => id === side.id)
    expect(stored?.side).toBeUndefined()
    expect(stored?.sideKept).toBe(true)

    const slash = await h.ask(side.id, '/status')
    expect(slash.text).toBe('/status')
    slash.end()
    await h.idle(side.id)

    const real = await h.ask(side.id, 'Now apply it')
    expect(real.text).toContain('no longer a side chat')
    expect(real.text.endsWith('Now apply it')).toBe(true)
    await h.sessions.flush()
    const after = (await h.file.load()).sessions.find(({ id }) => id === side.id)
    expect(after?.sideKept).toBeUndefined()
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

  // Multi-agent test harness for switching models, providers, and agents in side chats.
  interface AgentSpec {
    id: AgentId
    name: string
    forks?: boolean
    models: string[]
    modes: string[]
    defaultMode: string
    rememberedMode?: string
    failNextNew?: boolean
    failNextFork?: boolean
    injectHistory?: () => Promise<boolean>
  }

  function multiHarness(specs: AgentSpec[], extra?: { file?: ReturnType<typeof sessionsFile> }) {
    const sent: Sent<string>[] = []
    const targets = new Map<string, SessionTarget>()
    const choseCalls: { agentId: AgentId; optionId: string; value: string | boolean }[] = []
    const newSessionCalls = new Map<AgentId, { cwd: string; options?: SessionOptions }[]>()
    const forkSessionCalls = new Map<
      AgentId,
      { from: string; cwd: string; options?: SessionOptions }[]
    >()
    const resumeSessionCalls = new Map<AgentId, { id: string; options?: SessionOptions }[]>()
    const runtimes = new Map<AgentId, unknown>()
    const names = new Map<AgentId, string>()
    const optionEntries = new Map<
      AgentId,
      {
        config: ConfigOption[]
        remembered: Record<string, string | boolean>
        levels: Record<string, ConfigOption>
        noLevels: string[]
        noSpeeds: string[]
      }
    >()

    const makeConfig = (spec: AgentSpec, model: string, mode: string): ConfigOption[] => [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        value: model,
        choices: spec.models.map((value) => ({ value, name: value })),
      },
      ...(spec.modes.length > 0
        ? [
            {
              id: 'mode',
              name: 'Mode',
              category: 'mode' as const,
              type: 'select' as const,
              value: mode,
              choices: spec.modes.map((value) => ({ value, name: value })),
            },
          ]
        : []),
    ]

    for (const spec of specs) {
      let seq = 0
      const sessionState = new Map<string, { model: string; mode: string }>()
      const newCalls: { cwd: string; options?: SessionOptions }[] = []
      const forkCalls: { from: string; cwd: string; options?: SessionOptions }[] = []
      const resumeCalls: { id: string; options?: SessionOptions }[] = []
      newSessionCalls.set(spec.id, newCalls)
      forkSessionCalls.set(spec.id, forkCalls)
      resumeSessionCalls.set(spec.id, resumeCalls)
      names.set(spec.id, spec.name)
      optionEntries.set(spec.id, {
        config: makeConfig(spec, spec.models[0]!, spec.defaultMode),
        remembered: spec.rememberedMode ? { mode: spec.rememberedMode } : {},
        levels: {},
        noLevels: [],
        noSpeeds: [],
      })

      const connection = {
        injectHistory: spec.injectHistory,
        isClosed: false,
        closed: new Promise<void>(() => {}),
        register: (id: string, target: SessionTarget) => targets.set(id, target),
        unregister: () => {},
        reopen: () => {},
        newSession: async (cwd: string, options?: SessionOptions) => {
          newCalls.push({ cwd, options })
          if (spec.failNextNew) {
            spec.failNextNew = false
            throw new Error('auth required')
          }
          const sessionId = `${spec.id}-new-${++seq}`
          const model =
            options?.initialModel ??
            options?.providerLaunch?.env?.ANTHROPIC_MODEL ??
            spec.models[0]!
          const mode =
            options?.initialMode ?? (options?.fullAccess ? spec.modes.at(-1)! : spec.defaultMode)
          sessionState.set(sessionId, { model, mode })
          return { sessionId, config: makeConfig(spec, model, mode) }
        },
        loadSession: async (id: string) => {
          const st = sessionState.get(id) ?? { model: spec.models[0]!, mode: spec.defaultMode }
          return { config: makeConfig(spec, st.model, st.mode) }
        },
        resumeSession: async (id: string, _cwd: string, options?: SessionOptions) => {
          resumeCalls.push({ id, options })
          const st = sessionState.get(id) ?? { model: spec.models[0]!, mode: spec.defaultMode }
          const mode = options?.initialMode ?? st.mode
          sessionState.set(id, { model: st.model, mode })
          return { config: makeConfig(spec, st.model, mode) }
        },
        setConfigOption: async (id: string, optionId: string, value: string) => {
          const st = sessionState.get(id) ?? { model: spec.models[0]!, mode: spec.defaultMode }
          if (optionId === 'model') st.model = value
          if (optionId === 'mode') st.mode = value
          sessionState.set(id, st)
          return makeConfig(spec, st.model, st.mode)
        },
        forkSession: async (from: string, cwd: string, options?: SessionOptions) => {
          forkCalls.push({ from, cwd, options })
          if (spec.failNextFork) {
            spec.failNextFork = false
            throw new Error('provider cannot fork')
          }
          const parent = sessionState.get(from) ?? {
            model: spec.models[0]!,
            mode: spec.defaultMode,
          }
          const sessionId = `${spec.id}-fork-${++seq}`
          const mode = options?.initialMode ?? parent.mode
          sessionState.set(sessionId, { model: parent.model, mode })
          return { sessionId, config: makeConfig(spec, parent.model, mode) }
        },
        prompt: (acpSessionId: string, blocks: PromptBlock[]) =>
          new Promise((resolve) => {
            const st = sessionState.get(acpSessionId) ?? { model: null, mode: null }
            const target = targets.get(acpSessionId)
            sent.push({
              agentId: spec.id,
              acpSessionId,
              model: st.model,
              mode: st.mode,
              text: blocks.map((block) => (block.type === 'text' ? block.text : '')).join(''),
              end: (reply?: string) => {
                if (reply && target) {
                  target.apply({
                    patches: [
                      {
                        op: 'entry.add',
                        entry: {
                          kind: 'agent',
                          id: `a-${sent.length}-${Date.now()}`,
                          markdown: reply,
                          attachments: [],
                          streaming: false,
                        },
                      },
                    ],
                    effects: [],
                  })
                }
                resolve({ stopReason: 'end_turn' as StopReason, tokens: null, models: [] })
              },
            })
          }),
        cancel: async () => {},
        closeSession: async () => {},
      }
      runtimes.set(spec.id, {
        agentId: spec.id,
        init: {
          capabilities: {
            loadSession: true,
            resumeSession: true,
            closeSession: true,
            forkSession: spec.forks !== false,
            prompt: { image: false, audio: false, embeddedContext: false },
          },
        },
        connection,
      })
    }

    const optionsStore = new Proxy(
      {
        get: (id: AgentId) => optionEntries.get(id),
        rememberedOf: (id: AgentId) => optionEntries.get(id)?.remembered ?? {},
        rememberedForStart: (id: AgentId) => ({ ...(optionEntries.get(id)?.remembered ?? {}) }),
        rememberedEffortFor: () => undefined,
        chose: (agentId: AgentId, option: ConfigOption, value: string | boolean) => {
          choseCalls.push({ agentId, optionId: option.id, value })
          const entry = optionEntries.get(agentId)
          if (entry) entry.remembered[option.id] = value
        },
      },
      {
        get: (target, prop) => (prop in target ? target[prop as keyof typeof target] : () => {}),
      },
    ) as unknown as AgentOptionsStore

    const events = new Proxy({} as SessionEvents, { get: () => () => {} })
    const file = extra?.file ?? sessionsFile(tmpDir, () => {})
    const sessions = new SessionManager({
      platform: 'darwin',
      agents: {
        has: (id: AgentId) => runtimes.has(id),
        ids: () => [...runtimes.keys()],
        isDisabled: () => false,
        assertEnabled: () => {},
        runningConfig: () => null,
        sessionsChanged: () => {},
        restoreConfig: (_id: AgentId, config: unknown[]) => config,
        offersFullAccess: () => true,
        status: (id: AgentId) => ({
          state: 'ready',
          registered: true,
          capabilities: (runtimes.get(id) as { init: { capabilities: unknown } }).init.capabilities,
          limits: [],
        }),
        whileOpening: (_id: AgentId, start: Promise<unknown>) => start,
        runtime: (id: AgentId) => runtimes.get(id),
        ensureReady: async (id: AgentId) => runtimes.get(id),
        name: (id: AgentId) => names.get(id) ?? id,
        signedIn: () => {},
        authRequired: () => {},
        hasContext: () => false,
        refreshLimits: async () => {},
      } as unknown as AgentManager,
      options: optionsStore,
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

    const ask = async (sessionId: string, text: string): Promise<Sent<string>> => {
      const before = sent.length
      await sessions.prompt(sessionId, [{ type: 'text', text }], 'p1')
      await vi.waitFor(() => expect(sent.length).toBe(before + 1))
      return sent[before]!
    }
    const switchAndAsk = async (
      sessionId: string,
      agentId: AgentId,
      text: string,
      opts?: { options?: Record<string, string | boolean>; provider?: SessionProviderView | null },
    ): Promise<Sent<string>> => {
      const before = sent.length
      await sessions.switchAgent({
        sessionId,
        agentId,
        content: [{ type: 'text', text }],
        ...(opts?.options ? { options: opts.options } : {}),
        ...(opts?.provider !== undefined ? { provider: opts.provider } : {}),
      })
      await vi.waitFor(() => expect(sent.length).toBe(before + 1))
      return sent[before]!
    }
    const entries = async (sessionId: string) =>
      threadEntries(threadFromSnapshot(await sessions.snapshot(sessionId)))
    const idle = (sessionId: string): Promise<void> =>
      vi.waitFor(() => expect(sessions.summary(sessionId).status).toBe('ready'))

    return {
      sessions,
      sent,
      targets,
      choseCalls,
      newSessionCalls,
      forkSessionCalls,
      resumeSessionCalls,
      file,
      ask,
      switchAndAsk,
      entries,
      idle,
    }
  }

  const CLAUDE_SPEC: AgentSpec = {
    id: 'claude-code',
    name: 'Claude Code',
    models: ['claude-opus', 'claude-sonnet', 'claude-haiku'],
    modes: ['default', 'acceptEdits', 'auto', 'bypassPermissions'],
    defaultMode: 'bypassPermissions',
  }
  const CODEX_SPEC: AgentSpec = {
    id: 'codex',
    name: 'Codex',
    models: ['gpt-5.3', 'gpt-5.3-mini'],
    modes: ['read-only', 'workspace-write', 'agent', 'agent-full-access'],
    defaultMode: 'agent',
    rememberedMode: 'agent-full-access',
  }
  const GROK_SPEC: AgentSpec = {
    id: 'grok',
    name: 'Grok',
    forks: false,
    models: ['grok-4', 'grok-4-fast'],
    modes: ['default', 'auto', 'bypassPermissions'],
    defaultMode: 'auto',
    rememberedMode: 'bypassPermissions',
  }

  it('uses the chosen same-agent model on the first side question without mutating main or defaults', async () => {
    const h = multiHarness([CLAUDE_SPEC])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Fix the parser')
    m1.end('Updated parser.ts')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    await h.sessions.setConfigOption(side.id, 'model', 'claude-sonnet')
    // Re-opening or preparing must not overwrite the user's chosen model.
    await h.sessions.sides.open(main.id)
    const snapBefore = await h.sessions.snapshot(side.id)
    expect(snapBefore.session.config.find((o) => o.id === 'model')?.value).toBe('claude-sonnet')

    const q1 = await h.ask(side.id, 'Explain the fix')
    expect(h.forkSessionCalls.get('claude-code')).toHaveLength(1)
    expect(q1.model).toBe('claude-sonnet')
    q1.end('It splits tokens by calendar day.')
    await h.idle(side.id)

    const sideEntries = await h.entries(side.id)
    const endEntry = sideEntries.find((entry) => entry.kind === 'turn_end')
    expect(endEntry).toMatchObject({
      kind: 'turn_end',
      model: 'claude-sonnet',
      agentId: 'claude-code',
    })
    // Main conversation and global remembered defaults remain untouched.
    const mainSnap = await h.sessions.snapshot(main.id)
    expect(mainSnap.session.config.find((o) => o.id === 'model')?.value).toBe('claude-opus')
    expect(h.choseCalls).toEqual([])
  })

  it('carries main conversation when switching agent before first question without applying main model or mode', async () => {
    const h = multiHarness([CLAUDE_SPEC, CODEX_SPEC])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Refactor streak calculation')
    m1.end('Changed streak.ts to compare calendar dates')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    const q1 = await h.switchAndAsk(side.id, 'codex', 'Any edge cases?', {
      options: { model: 'gpt-5.3-mini' },
    })

    // Never forked main; opened a fresh Codex session in read-only mode with Codex's model.
    expect(h.forkSessionCalls.get('claude-code')).toHaveLength(0)
    expect(h.forkSessionCalls.get('codex')).toHaveLength(0)
    expect(h.newSessionCalls.get('codex')).toHaveLength(1)
    expect(h.newSessionCalls.get('codex')![0]!.options?.initialMode).toBe('read-only')
    expect(h.newSessionCalls.get('codex')![0]!.options?.fullAccess).toBeUndefined()
    expect(q1.agentId).toBe('codex')
    expect(q1.model).toBe('gpt-5.3-mini')
    expect(q1.mode).toBe('read-only')
    expect(q1.text).toContain('Refactor streak calculation')
    expect(q1.text).toContain('Changed streak.ts to compare calendar dates')
    expect(q1.text).toContain('Any edge cases?')
    q1.end('Watch out for DST transitions.')
    await h.idle(side.id)

    const sideEntries = await h.entries(side.id)
    const takeover = sideEntries.find((entry) => entry.kind === 'takeover')
    expect(takeover).toMatchObject({ kind: 'takeover', agentId: 'codex', turns: 1, omitted: 0 })
    // Main session and remembered defaults are untouched.
    expect(h.sessions.summary(main.id).agentId).toBe('claude-code')
    expect(h.choseCalls).toEqual([])
  })

  it('carries both main conversation and prior side Q&A when switching agent mid-side-chat', async () => {
    const h = multiHarness([CLAUDE_SPEC, CODEX_SPEC])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Fix midnight bug')
    m1.end('Fixed in streak.ts')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    const s1 = await h.ask(side.id, 'What timezone does it use?')
    s1.end('It uses the account timezone.')
    await h.idle(side.id)

    const s2 = await h.switchAndAsk(side.id, 'codex', 'Double check timezone fallback')
    expect(s2.agentId).toBe('codex')
    expect(s2.text).toContain('Fix midnight bug')
    expect(s2.text).toContain('What timezone does it use?')
    expect(s2.text).toContain('It uses the account timezone.')
    expect(s2.text).toContain('Double check timezone fallback')
    s2.end('Looks good.')
    await h.idle(side.id)

    const takeover = (await h.entries(side.id)).find((entry) => entry.kind === 'takeover')
    expect(takeover).toMatchObject({
      turns: 2,
      omitted: 0,
      carried: expect.stringMatching(/Fix midnight bug[\s\S]*What timezone does it use\?/),
    })
  })

  it.each([false, true])(
    'counts omitted turns from both histories when native injection returns %s',
    async (accepted) => {
      const injectHistory = vi.fn(async () => accepted)
      const h = multiHarness([CLAUDE_SPEC, { ...CODEX_SPEC, injectHistory }])
      const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
      const side = await h.sessions.sides.open(main.id)
      for (const [id, topic] of [
        [main.id, 'main'],
        [side.id, 'side'],
      ] as const) {
        const first = await h.ask(id, 'a'.repeat(40_000))
        first.end('b'.repeat(40_000))
        await h.idle(id)
        const last = await h.ask(id, `Latest ${topic} question`)
        last.end(`Latest ${topic} reply`)
        await h.idle(id)
      }

      const next = await h.switchAndAsk(side.id, 'codex', 'Continue')
      expect(injectHistory).toHaveBeenCalledTimes(1)
      expect(next.text).toContain('Latest main reply')
      expect(next.text.includes('Latest side reply')).toBe(!accepted)
      next.end('Done')
      await h.idle(side.id)
      const takeover = (await h.entries(side.id)).find((entry) => entry.kind === 'takeover')
      expect(takeover).toMatchObject({
        turns: 2,
        omitted: 2,
        carried: expect.stringMatching(/Latest main reply[\s\S]*Latest side reply/),
      })
    },
  )

  it('keeps main history unread when a side chat switch stops before dispatch', async () => {
    const h = multiHarness([CLAUDE_SPEC, CODEX_SPEC])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const first = await h.ask(main.id, 'Fix midnight bug')
    first.end('Fixed in streak.ts')
    await h.idle(main.id)
    const side = await h.sessions.sides.open(main.id)
    const question = await h.ask(side.id, 'What timezone does it use?')
    question.end('Account timezone')
    await h.idle(side.id)

    clock = 20_000
    vi.spyOn(h.sessions.pluginMessages, 'attachments').mockImplementationOnce(async () => {
      await h.sessions.cancel(side.id)
      return null
    })
    await h.sessions.switchAgent({
      sessionId: side.id,
      agentId: 'codex',
      content: [{ type: 'text', text: 'Never sent' }],
    })
    await h.idle(side.id)
    expect(h.sent).toHaveLength(2)
    expect(h.sessions.summary(side.id).side?.readAt).toBe(10_000)
    const card = async () => (await h.entries(side.id)).find((entry) => entry.kind === 'takeover')
    expect(await card()).toMatchObject({ turns: 0, omitted: 0, carried: '' })
    const retry = await h.ask(side.id, 'Try again')
    expect(retry.text).toContain('Fixed in streak.ts')
    expect(retry.text).toContain('Account timezone')
    retry.end('Done')
    await h.idle(side.id)
    expect(h.sessions.summary(side.id).side?.readAt).toBe(20_000)
    expect(await card()).toMatchObject({ turns: 2, omitted: 0 })
  })

  it('resumes original agent and catches up both missed main turns and missed side turns without rereading full main', async () => {
    const h = multiHarness([CLAUDE_SPEC, CODEX_SPEC])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Initial parser work')
    m1.end('Done parser')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    clock = 20_000
    const s1 = await h.ask(side.id, 'First question on Claude')
    s1.end('First answer from Claude')
    await h.idle(side.id)
    const claudeForkId = s1.acpSessionId

    // Main advances by one turn, and side switches to Codex and asks a question.
    const m2 = await h.ask(main.id, 'Second main turn: lexer')
    m2.end('Done lexer')
    await h.idle(main.id)

    clock = 30_000
    const s2 = await h.switchAndAsk(side.id, 'codex', 'Second question on Codex')
    s2.end('Codex answer about lexer')
    await h.idle(side.id)

    // Switch back to Claude: resumes Claude's fork, catches up BOTH m2 and s2, without resending m1!
    clock = 40_000
    const s3 = await h.switchAndAsk(side.id, 'claude-code', 'Back to Claude')
    expect(s3.agentId).toBe('claude-code')
    expect(s3.acpSessionId).toBe(claudeForkId)
    expect(h.resumeSessionCalls.get('claude-code')?.some((c) => c.id === claudeForkId)).toBe(true)
    expect(s3.text).toContain('Second main turn: lexer')
    expect(s3.text).toContain('Second question on Codex')
    expect(s3.text).toContain('Codex answer about lexer')
    expect(s3.text).not.toContain('Initial parser work')
    s3.end('All caught up.')
    await h.idle(side.id)
  })

  it('enforces read-only on claude-code newSession, codex initialMode, and downgrades/restores ask on unholdable agents', async () => {
    const h = multiHarness([CODEX_SPEC, CLAUDE_SPEC, GROK_SPEC])
    const main = await h.sessions.create({ agentId: 'codex', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Build index')
    m1.end('Built index')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    expect(side.side).toMatchObject({ access: 'read', readOnly: true, canAsk: true })

    // 1. Switch to claude-code (newSession path, NOT fork): beforeTool must still block writes!
    const sClaude = await h.switchAndAsk(side.id, 'claude-code', 'Check index')
    expect(h.newSessionCalls.get('claude-code')![0]!.options?.watchTools).toBe(true)
    const claudeTarget = h.targets.get(sClaude.acpSessionId)!
    const { signal } = new AbortController()
    expect(claudeTarget.hasToolPlugins!()).toBe(true)
    expect(await claudeTarget.beforeTool!(request({ toolName: 'Write' }), signal)).toMatchObject({
      stop: expect.any(String),
    })
    expect(await claudeTarget.beforeTool!(request({ toolName: 'Read' }), signal)).toBeNull()
    sClaude.end('Checked.')
    await h.idle(side.id)

    // 2. Switch to codex (newSession path): initialMode is read-only before first prompt!
    const sCodex = await h.switchAndAsk(side.id, 'codex', 'Check on codex')
    expect(sCodex.mode).toBe('read-only')
    expect(h.newSessionCalls.get('codex')!.at(-1)!.options?.initialMode).toBe('read-only')
    const codexTarget = h.targets.get(sCodex.acpSessionId)!
    expect(await codexTarget.requestPermission(request({}), signal)).toMatchObject({
      optionId: 'no',
    })
    sCodex.end('Codex checked.')
    await h.idle(side.id)

    // 3. Switch to unholdable agent (grok, remembered default bypassPermissions): access becomes ask & mode clamped to default!
    const sGrok = await h.switchAndAsk(side.id, 'grok', 'Ask Grok')
    expect(h.sessions.summary(side.id).side).toMatchObject({
      access: 'ask',
      readOnly: false,
      canAsk: true,
    })
    expect(h.newSessionCalls.get('grok')![0]!.options?.fullAccess).toBeUndefined()
    expect(sGrok.mode).toBe('default')
    await expect(h.sessions.sides.setAccess(side.id, 'read')).rejects.toThrow()
    sGrok.end('Grok answered.')
    await h.idle(side.id)

    // 4. Switch back to claude-code (holdable): access automatically restores to read!
    const sBack = await h.switchAndAsk(side.id, 'claude-code', 'Back to Claude')
    expect(h.sessions.summary(side.id).side).toMatchObject({ access: 'read', readOnly: true })
    expect(h.targets.get(sBack.acpSessionId)!.hasToolPlugins!()).toBe(true)
    sBack.end('Restored.')
    await h.idle(side.id)
  })

  it('clamps follow access across harnesses to never exceed main chat rank even when target default is full access', async () => {
    const claudeAcceptEdits: AgentSpec = { ...CLAUDE_SPEC, defaultMode: 'acceptEdits' }
    const h = multiHarness([claudeAcceptEdits, CODEX_SPEC, GROK_SPEC])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Edit file')
    m1.end('Edited')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    await h.sessions.sides.setAccess(side.id, 'follow')

    // Main is Claude acceptEdits (rank 2). Codex remembered default is agent-full-access (rank 4).
    // Codex must be clamped to workspace-write (rank 2), never agent or agent-full-access.
    const sCodex = await h.switchAndAsk(side.id, 'codex', 'Continue on Codex')
    expect(h.newSessionCalls.get('codex')![0]!.options?.fullAccess).toBeUndefined()
    expect(sCodex.mode).toBe('workspace-write')
    sCodex.end('Done on Codex')
    await h.idle(side.id)

    // Grok has modes default (1), auto (3), bypassPermissions (4) — no rank 2.
    // Must clamp strictly narrower to default (rank 1), never auto or bypassPermissions.
    const sGrok = await h.switchAndAsk(side.id, 'grok', 'Continue on Grok')
    expect(h.newSessionCalls.get('grok')![0]!.options?.fullAccess).toBeUndefined()
    expect(sGrok.mode).toBe('default')
    sGrok.end('Done on Grok')
    await h.idle(side.id)
  })

  it('still forks when unchanged or after reverting a failed pre-first-question agent switch', async () => {
    const failingCodex: AgentSpec = { ...CODEX_SPEC, failNextNew: true }
    const h = multiHarness([CLAUDE_SPEC, failingCodex])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Main work')
    m1.end('Done')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    // Attempt switching to Codex before first question, which fails during newSession.
    await h.sessions.switchAgent({
      sessionId: side.id,
      agentId: 'codex',
      content: [{ type: 'text', text: 'Try Codex' }],
    })
    await vi.waitFor(() => expect(h.sessions.summary(side.id).status).toBe('failed'))
    expect(h.forkSessionCalls.get('claude-code')).toHaveLength(0)

    // Revert back to Claude (main's agent and model) and ask: must clear carry and fork main!
    const q1 = await h.switchAndAsk(side.id, 'claude-code', 'Ask on Claude after revert', {
      options: { model: 'claude-opus' },
    })
    expect(h.forkSessionCalls.get('claude-code')).toHaveLength(1)
    expect(q1.agentId).toBe('claude-code')
    expect(q1.model).toBe('claude-opus')
    expect(q1.acpSessionId).toMatch(/^claude-code-fork-/)
    q1.end('Forked cleanly.')
    await h.idle(side.id)
  })

  it('preserves side chat agent, model, and access across host restart and keeps read-only intact', async () => {
    const file = sessionsFile(tmpDir, () => {})
    const h1 = multiHarness([CLAUDE_SPEC, CODEX_SPEC], { file })
    const main = await h1.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h1.ask(main.id, 'Main prompt')
    m1.end('Main reply')
    await h1.idle(main.id)

    const side = await h1.sessions.sides.open(main.id)
    const s1 = await h1.switchAndAsk(side.id, 'codex', 'Ask Codex', {
      options: { model: 'gpt-5.3-mini' },
    })
    s1.end('Codex reply')
    await h1.idle(side.id)
    await h1.sessions.flush()
    h1.sessions.shutdown()
    await h1.sessions.flush()

    // Restart a fresh SessionManager against the same sessions file.
    const h2 = multiHarness([CLAUDE_SPEC, CODEX_SPEC], { file })
    await h2.sessions.load()
    const restored = h2.sessions.summary(side.id)
    expect(restored.agentId).toBe('codex')
    expect(restored.model).toBe('gpt-5.3-mini')
    expect(restored.side).toMatchObject({ of: main.id, access: 'read', readOnly: true })
    const s2 = await h2.ask(side.id, 'Follow up after restart')
    expect(s2.agentId).toBe('codex')
    expect(s2.mode).toBe('read-only')
    s2.end('Still read-only.')
    await h2.idle(side.id)
  })

  it('keeps read-only active and carries main conversation after switching to a custom provider', async () => {
    const claudeNoCrossFork: AgentSpec = { ...CLAUDE_SPEC, failNextFork: true }
    const h = multiHarness([claudeNoCrossFork])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    const m1 = await h.ask(main.id, 'Main context for provider test')
    m1.end('Main reply for provider test')
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    const provider: SessionProviderView = {
      providerId: 'openrouter',
      protocol: 'anthropic',
      model: 'anthropic/claude-sonnet-4',
    }
    await h.sessions.setProvider(side.id, provider, false)
    // Preparing a blank side chat must not overwrite the chosen provider or model.
    await h.sessions.sides.open(main.id)
    expect(h.sessions.summary(side.id).provider).toMatchObject(provider)

    // When cross-provider fork fails on Claude Code, it falls back to renew() + carried main text
    // while keeping watchTools / read-only enforcement active.
    const q1 = await h.ask(side.id, 'Ask via provider')
    expect(h.newSessionCalls.get('claude-code')!.at(-1)!.options?.watchTools).toBe(true)
    expect(q1.text).toContain('Main context for provider test')
    const target = h.targets.get(q1.acpSessionId)!
    const { signal } = new AbortController()
    expect(target.hasToolPlugins!()).toBe(true)
    expect(await target.beforeTool!(request({ toolName: 'Write' }), signal)).toMatchObject({
      stop: expect.any(String),
    })
    q1.end('Answered via provider.')
    await h.idle(side.id)

    // Crossing back from custom provider to official via switchAgent also preserves read-only
    // and carries both main context and the earlier side Q&A.
    const q2 = await h.switchAndAsk(side.id, 'claude-code', 'Back to official', {
      provider: null,
      options: { model: 'claude-opus' },
    })
    expect(q2.text).toContain('Main context for provider test')
    expect(q2.text).toContain('Ask via provider')
    const target2 = h.targets.get(q2.acpSessionId)!
    expect(target2.hasToolPlugins!()).toBe(true)
    expect(await target2.beforeTool!(request({ toolName: 'Write' }), signal)).toMatchObject({
      stop: expect.any(String),
    })
    q2.end('Back on official.')
    await h.idle(side.id)
  })

  it('drops sideKept when switching to a fresh agent and restores it when returning to the prior native session', async () => {
    const h = multiHarness([
      {
        id: 'claude-code',
        name: 'Claude',
        forks: true,
        models: ['claude-sonnet'],
        modes: ['default', 'bypassPermissions'],
        defaultMode: 'bypassPermissions',
      },
      {
        id: 'codex',
        name: 'Codex',
        forks: true,
        models: ['gpt-5'],
        modes: ['read-only', 'default', 'agent-full-access'],
        defaultMode: 'default',
      },
    ])
    const main = await h.sessions.create({ agentId: 'claude-code', projectPath: projectDir })
    ;(await h.ask(main.id, 'Main work')).end()
    await h.idle(main.id)

    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'Side question')).end()
    await h.idle(side.id)
    await h.sessions.sides.keep(side.id)

    // Switch to a brand new Codex session before sending: Codex never saw sideInstructions.
    const onCodex = await h.switchAndAsk(side.id, 'codex', 'Continue on Codex')
    expect(onCodex.text).not.toContain('no longer a side chat')
    onCodex.end('Done on Codex.')
    await h.idle(side.id)

    // Returning to Claude's earlier native session must still tell Claude it left the side chat.
    const backOnClaude = await h.switchAndAsk(side.id, 'claude-code', 'Continue on Claude')
    expect(backOnClaude.text).toContain('no longer a side chat')
    backOnClaude.end('Done on Claude.')
    await h.idle(side.id)
  })

  it('rolls back side access if syncMode fails during keep()', async () => {
    const h = multiHarness([
      {
        id: 'antigravity',
        name: 'Antigravity',
        forks: true,
        models: ['gemini'],
        modes: ['default', 'dangerously-skip-permissions'],
        defaultMode: 'dangerously-skip-permissions',
      },
    ])
    const main = await h.sessions.create({ agentId: 'antigravity', projectPath: projectDir })
    ;(await h.ask(main.id, 'Main work')).end()
    await h.idle(main.id)
    const side = await h.sessions.sides.open(main.id)
    ;(await h.ask(side.id, 'Look around')).end()
    await h.idle(side.id)
    const runtime = h.sessions['deps'].agents.runtime('antigravity')!
    vi.spyOn(runtime.connection, 'setConfigOption').mockRejectedValueOnce(
      new Error('restart failed'),
    )
    await expect(h.sessions.sides.keep(side.id)).rejects.toThrow('restart failed')
    expect(h.sessions.summary(side.id).side?.access).toBe('read')
  })
})
