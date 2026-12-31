// What counts as waiting for the user (#10216): only requests that are still there, whichever way
// one ends, and every one that is.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ALREADY_ANSWERED, type SessionSummary } from '@shared/agent-host'
import type { AgentId, ThreadEntry, ToolEntry } from '@shared/thread'
import { mapPermissionToolCall } from '../acp/mapper'
import { ClaudeMapper } from '../claude/mapper'
import { commandApproval } from '../codex/approvals'
import { ThreadMapper } from '../codex/mapper'
import type { AgentManager } from '../agents'
import type { PermissionAnswer, PermissionRequest, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import type { SubagentState } from '../session-updates'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { inThreadWorker } from '../testing/thread-worker'
import { ThreadStore } from '../threads/store'
import type { SessionEvents, SessionManagerDeps } from './deps'

let dir = ''
const stops: (() => Promise<void>)[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-waiting-requests-'))
})

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await rm(dir, { recursive: true, force: true })
})

/** The app on the test's data folder, with one agent whose turns end when the test says so. */
async function launch(plugins?: SessionManagerDeps['plugins'], agentId: AgentId = 'codex') {
  const targets = new Map<string, SessionTarget>()
  let acpIds = 0
  let endTurn: ((failure?: Error) => void) | null = null
  let exit: (agentId: AgentId) => void = () => {}
  const badges: number[] = []
  const notices: unknown[][] = []
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (id: string, target: SessionTarget) => targets.set(id, target),
    unregister: (id: string) => targets.delete(id),
    newSession: async () => ({ sessionId: `acp-${++acpIds}`, config: [], commands: [] }),
    resumeSession: async () => ({ config: [], commands: [] }),
    reopen: () => {},
    closeSession: async () => {},
    cancel: async () => endTurn?.(),
    prompt: () =>
      new Promise((resolve, reject) => {
        endTurn = (failure) => {
          endTurn = null
          if (failure) reject(failure)
          else resolve({ stopReason: 'end_turn', tokens: null, models: [] })
        }
      }),
  }
  const runtime = {
    agentId,
    init: { capabilities: { resumeSession: true, closeSession: true }, agentInfo: null },
    connection,
  }
  const agents = {
    has: () => true,
    name: () => 'Codex',
    isDisabled: () => false,
    assertEnabled: () => {},
    signedIn: () => {},
    status: () => ({ state: 'ready', capabilities: runtime.init.capabilities, limits: [] }),
    runtime: () => runtime,
    ensureReady: async () => runtime,
    whileOpening: (_id: string, start: Promise<unknown>) => start,
    runningConfig: () => null,
    environmentConfig: () => null,
    sessionsChanged: () => {},
    sessionActivityChanged: () => {},
    restoreConfig: (_id: string, config: unknown) => config,
    context: () => false,
    contextEstimates: () => false,
    usesRouter: () => false,
    set hooks(hooks: { agentExited(agentId: AgentId): void }) {
      exit = (agentId) => hooks.agentExited(agentId)
    },
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager
  const log = () => {}
  const threads = new ThreadStore({
    file: path.join(dir, 'threads.db'),
    createWorker: (data) => inThreadWorker(data),
    log,
  })
  const project = { path: dir, name: 'repo', addedAt: 1, lastOpenedAt: 1 }
  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => [project],
      find: () => project,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, log),
    returned: returnedFile(dir, log),
    portOpen: () => false,
    threads,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, {
      get: (_target, name) =>
        name === 'badge'
          ? (count: number) => void badges.push(count)
          : name === 'attention'
            ? (...args: unknown[]) => void notices.push(args)
            : () => {},
    }),
    settings: () =>
      ({
        startModes: {},
        startedSessions: { working: null, reports: null, unarchived: null },
      }) as never,
    ...(plugins ? { plugins } : {}),
  })
  await sessions.load()
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    endTurn?.()
    sessions.shutdown()
    await sessions.flush()
    await threads.close()
  }
  stops.push(stop)

  /** A session whose turn runs, and what its agent sends. */
  const running = async () => {
    const { id } = await sessions.create({ agentId, projectPath: dir })
    void sessions.prompt(id, [{ type: 'text', text: 'Go' }])
    await expect.poll(() => endTurn !== null && targets.has(`acp-${acpIds}`)).toBe(true)
    return { id, target: targets.get(`acp-${acpIds}`)! }
  }
  /** The agent of `target` asks to run a command. */
  const ask = (target: SessionTarget, name: string, extra: Partial<PermissionRequest> = {}) => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: `tool-${name}`,
      title: `Run ${name}`,
      toolKind: 'execute',
      status: 'pending',
      content: [],
      locations: [],
      rawInput: name,
      permission: null,
      permissionResult: null,
    }
    const abort = new AbortController()
    const answer = target.requestPermission(
      {
        toolCallId: `call-${name}`,
        toolEntryId: entry.id,
        options: [
          { id: 'yes', name: 'Allow', kind: 'allow_once' },
          { id: 'no', name: 'Deny', kind: 'reject_once' },
        ],
        output: { patches: [{ op: 'entry.add', entry }], effects: [] },
        ...extra,
      },
      abort.signal,
    )
    answer.catch(() => {})
    return { answer, abort }
  }
  /** What the session is said to wait for, and the entries a click on that leads to. */
  const waiting = async (id: string): Promise<[number, string[]]> => [
    sessions.summary(id).permissionCount,
    (await sessions.requests(id)).entries.map((entry) => entry.id),
  ]
  const requestOf = async (id: string, entryId: string): Promise<string> => {
    const entry = (await sessions.open(id)).entries.find((item) => item.id === entryId)
    return (entry as Extract<ThreadEntry, { kind: 'tool' }>).permission!.requestId
  }
  return {
    sessions,
    targets,
    badges,
    notices,
    stop,
    running,
    ask,
    waiting,
    requestOf,
    exit: () => exit(agentId),
    endTurn: (failure?: Error) => endTurn?.(failure),
  }
}

const shown = (summary: SessionSummary) => [
  summary.status,
  summary.attention === 'permission',
  summary.permissionCount,
]

describe('pending command approvals', () => {
  const yes = { optionId: 'yes' }
  const phone = { id: 'phone', name: 'Phone' }

  async function start(provider: 'ACP' | 'Claude' | 'Codex' = 'ACP', read = false) {
    const app = await launch(undefined, provider === 'Claude' ? 'claude-code' : 'codex')
    const { id, target } = await app.running()
    const claude = new ClaudeMapper(id, dir)
    const codex = new ThreadMapper()
    const map = (cwd: string, extra = {}) => {
      const ctx = target.context()
      const input = { command: 'pwd', cwd, ...extra }
      if (provider === 'Claude') {
        return claude.permissionTool(ctx, { type: 'tool_use', id: 'call', name: 'Bash', input }, id)
      }
      if (provider === 'Codex') {
        return commandApproval(
          {
            threadId: 't',
            turnId: 'turn',
            itemId: 'call',
            ...input,
            availableDecisions: ['accept', 'decline'],
          },
          codex,
          ctx,
        ).request.output
      }
      return mapPermissionToolCall(
        { toolCallId: 'call', title: 'Run', kind: 'execute', rawInput: input },
        ctx,
      ).output
    }
    const output = read
      ? map(dir, {
          command: 'cat a',
          commandActions: [{ type: 'read', command: 'cat a', name: 'a', path: 'a' }],
        })
      : map('/old')
    const first = output.patches.find((p) => p.op === 'entry.add')
    if (!first || first.op !== 'entry.add') throw new Error('Missing command')
    const toolEntryId = first.entry.id
    const { answer, abort } = app.ask(target, 'pwd', { toolEntryId, toolCallId: 'call', output })
    const current = () => app.requestOf(id, toolEntryId)
    const initial = await current()
    return { ...app, id, target, map, answer, abort, current, initial, toolEntryId }
  }

  it('keeps the phone approval when only the cwd trailing separator changes', async () => {
    const { id, sessions, initial, target, map, current, answer, notices } = await start('ACP')
    target.apply(map('/old/'))
    expect(await current()).toBe(initial)
    expect(notices).toHaveLength(1)
    await sessions.respond(id, initial, yes, phone)
    expect(await answer).toEqual(yes)
  })

  it.each([
    ['/', '//'],
    ['relative', 'relative/'],
    ['/old/link/..', '/old/'],
    ['/old/..', '/old/../'],
  ])('keeps cwd changes from %s to %s distinct', async (before, after) => {
    const { target, map, current, abort } = await start('ACP')
    target.apply(map(before))
    const previous = await current()
    target.apply(map(after))
    expect(await current()).not.toBe(previous)
    abort.abort()
  })

  it('still checks other execution fields when the cwd gains a slash', async () => {
    const { target, map, current, abort } = await start('ACP')
    target.apply(map('/old', { env: { cwd: '/data' } }))
    const previous = await current()
    target.apply(map('/old/', { env: { cwd: '/data/' } }))
    expect(await current()).not.toBe(previous)
    abort.abort()
  })

  it.each(['ACP', 'Codex', 'Claude'] as const)(
    'rejects a disconnected phone response after %s changes cwd',
    async (provider) => {
      const { id, sessions, initial, target, map, current, answer, notices } = await start(provider)
      target.apply(map('/new'))
      expect(() => sessions.respond(id, initial, yes, phone)).toThrow()
      const next = await current()
      expect(next).not.toBe(initial)
      expect((await sessions.requests(id)).entries).toMatchObject([
        { commandInput: expect.stringContaining('/new'), permission: { requestId: next } },
      ])
      expect(notices.at(-1)?.[4]).toMatchObject({ id: next })
      expect(sessions.summary(id).permissionCount).toBe(1)
      await sessions.respond(id, next, yes)
      expect(await answer).toEqual(yes)
    },
  )

  it('keeps a Codex remote target on progress and clears a superseded directory', async () => {
    const { target, map, id, sessions, current, abort } = await start('Codex')
    target.apply(map('/old', { environmentId: 'remote-1' }))
    const remote = await current()
    const progress = (cwd: string) =>
      new ThreadMapper().notification(
        'item/started',
        {
          threadId: 't',
          turnId: 'turn',
          item: {
            id: 'call',
            type: 'commandExecution',
            command: 'pwd',
            cwd,
            commandActions: [],
            status: 'inProgress',
            aggregatedOutput: null,
            exitCode: null,
          },
        },
        target.context(),
      )!
    target.apply(progress('/old'))
    expect(await current()).toBe(remote)
    target.apply(map('/old', { environmentId: 'local' }))
    const local = await current()
    expect(local).not.toBe(remote)
    target.apply(progress(dir))
    expect(await current()).not.toBe(local)
    expect((await sessions.requests(id)).entries[0]).toMatchObject({ commandInput: null })
    abort.abort()
  })

  it('replaces the displayed command when Codex revises an active item', async () => {
    const { target, map, id, sessions, current, initial, abort } = await start('Codex')
    target.apply(map('/old', { command: 'whoami' }))
    expect(await current()).not.toBe(initial)
    expect((await sessions.requests(id)).entries[0]).toMatchObject({ rawInput: 'whoami' })
    abort.abort()
  })

  it('rechecks Codex read arguments even in the default directory', async () => {
    const { initial, target, map, current, abort } = await start('Codex', true)
    target.apply(
      map(dir, {
        command: 'cat b',
        commandActions: [{ type: 'read', command: 'cat b', name: 'b', path: 'b' }],
      }),
    )
    expect(await current()).not.toBe(initial)
    abort.abort()
  })

  it('compares hidden values beyond the clipped preview, excluding explanations', async () => {
    const { target, map, current, abort } = await start()
    const value = 'a'.repeat(70000)
    target.apply(map('/old', { env: { PKG_AUTH: value } }))
    const first = await current()
    target.apply(map('/old', { description: 'More words', env: { PKG_AUTH: value } }))
    expect(await current()).toBe(first)
    target.apply(map('/old', { description: 'More words', env: { PKG_AUTH: value + 'x' } }))
    expect(await current()).not.toBe(first)
    abort.abort()
  })

  it('does not revive an id when both changes arrive in one batch', async () => {
    const { target, map, current, initial, abort } = await start()
    target.apply({ patches: [...map('/new').patches, ...map('/old').patches], effects: [] })
    expect(await current()).not.toBe(initial)
    abort.abort()
  })

  it('keeps the same request for progress, locations, reordered fields and explanations', async () => {
    const { target, toolEntryId, current, initial, notices, abort } = await start()
    target.apply({
      patches: [
        {
          op: 'entry.update',
          id: toolEntryId,
          changes: {
            title: 'Running',
            status: 'in_progress',
            locations: [{ path: '/elsewhere' }],
            content: [{ type: 'markdown', markdown: 'output' }],
            description: 'More information',
            commandInput: JSON.stringify({
              description: 'Additional words',
              cwd: '/old',
              command: 'pwd',
            }),
          },
        },
      ],
      effects: [],
    })
    expect(await current()).toBe(initial)
    expect(notices).toHaveLength(1)
    abort.abort()
  })

  it('updates the external preview for a new title without re-asking', async () => {
    const { target, id, sessions, toolEntryId, initial, notices, abort } = await start()
    target.apply({
      patches: [
        { op: 'entry.update', id: toolEntryId, changes: { title: 'env PKG_AUTH=hidden pwd' } },
      ],
      effects: [],
    })
    expect((await sessions.requests(id)).entries[0]).toMatchObject({
      permission: { requestId: initial, commandPreview: 'pwd' },
    })
    expect(notices).toHaveLength(1)
    abort.abort()
  })

  it('invalidates both late answers when a command changes back during unlock', async () => {
    const { sessions, id, target, map, current, initial, answer } = await start()
    target.apply(map('/new'))
    const second = await current()
    target.apply(map('/old'))
    const last = await current()
    expect(new Set([initial, second, last]).size).toBe(3)
    for (const stale of [initial, second]) {
      expect(() => sessions.respond(id, stale, yes, phone)).toThrow()
      await expect(sessions.respondFromBot(id, stale, yes)).rejects.toThrow()
    }
    await sessions.respondFromBot(id, last, yes)
    expect(await answer).toEqual(yes)
  })

  it('invalidates a desktop and batch selection without settling another request', async () => {
    const { sessions, id, target, map, current, initial, ask, requestOf, answer } = await start()
    const peer = ask(target, 'other')
    const other = await requestOf(id, 'tool-other')
    target.apply(map('/new'))
    expect(() => sessions.respond(id, initial, yes)).toThrow()
    const results = await Promise.allSettled(
      [initial, other].map(async (key) => sessions.respond(id, key, yes, phone)),
    )
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled'])
    expect(await peer.answer).toEqual(yes)
    await sessions.respond(id, await current(), { optionId: 'no' })
    expect(await answer).toEqual({ optionId: 'no' })
  })

  it('rotates for argv boundaries, hidden environment and remote targets and still withdraws on abort', async () => {
    const { target, id, map, abort, answer, waiting, current, initial } = await start()
    const seen = new Set([initial])
    for (const extra of [
      { command: 'ls a b' },
      { command: ['ls', 'a b'] },
      { command: ['ls', 'a', 'b'] },
      { env: { PKG_AUTH: 'first' } },
      { env: { PKG_AUTH: 'second' } },
      { remote: { host: 'one' } },
      { remote: { host: 'two' } },
    ]) {
      target.apply(map('/old', extra))
      const key = await current()
      expect(seen.has(key)).toBe(false)
      seen.add(key)
    }
    abort.abort(new Error('withdrawn'))
    await expect(answer).rejects.toThrow('withdrawn')
    expect(await waiting(id)).toEqual([0, []])
  })

  it('refreshes the phone preview and every notice without changing the in-app command', async () => {
    const { target, id, map, abort, sessions, notices } = await start()
    const command = "PKG_AUTH='hidden中文' pwd"
    target.apply(map('/new', { command }))
    expect((await sessions.requests(id)).entries).toMatchObject([
      {
        rawInput: command,
        permission: { commandPreview: 'PKG_AUTH=<redacted> pwd' },
      },
    ])
    expect(notices).toHaveLength(2)
    expect(JSON.stringify(notices)).not.toContain('hidden')
    abort.abort()
  })
})

describe('what waits for the user', () => {
  it('counts each request that is there, and drops only the one the agent takes back', async () => {
    const { sessions, running, ask, waiting, badges } = await launch()
    const { id, target } = await running()
    const first = ask(target, 'one')
    ask(target, 'two')
    expect(await waiting(id)).toEqual([2, ['tool-one', 'tool-two']])
    first.abort.abort(new Error('taken back'))
    expect(await waiting(id)).toEqual([1, ['tool-two']])
    expect(shown(sessions.summary(id))).toEqual(['awaiting_permission', true, 1])
    expect(badges.at(-1)).toBe(1)
  })

  it('leaves nothing behind when the session is stopped', async () => {
    const { sessions, running, ask, waiting, badges } = await launch()
    const { id, target } = await running()
    const { answer } = ask(target, 'one')
    await sessions.cancel(id)
    expect(await answer).toBe('cancelled')
    expect(await waiting(id)).toEqual([0, []])
    expect(sessions.summary(id).status).not.toBe('awaiting_permission')
    expect(badges.at(-1)).toBe(0)
  })

  it('asks nothing for a turn that was stopped while plugins looked at its request', async () => {
    const looks: ((verdict: null) => void)[] = []
    const { sessions, running, ask, waiting } = await launch({
      wants: (event: string) => event === 'session.permissionRequested',
      check: () => new Promise<null>((resolve) => void looks.push(resolve)),
    } as unknown as SessionManagerDeps['plugins'])
    const { id, target } = await running()
    const stopped = ask(target, 'one')
    await expect.poll(() => looks.length).toBe(1)
    await sessions.cancel(id)
    await expect.poll(() => sessions.summary(id).status).toBe('ready')
    looks[0]!(null)
    expect(await stopped.answer).toBe('cancelled')
    expect(await waiting(id)).toEqual([0, []])

    // One nobody stopped still comes to the user.
    void sessions.prompt(id, [{ type: 'text', text: 'Again' }])
    await expect.poll(() => sessions.summary(id).status).toBe('running')
    ask(target, 'two')
    await expect.poll(() => looks.length).toBe(2)
    looks[1]!(null)
    await expect.poll(() => waiting(id)).toEqual([1, ['tool-two']])
  })

  it('leaves nothing behind when the agent exits', async () => {
    const { running, ask, waiting, exit, badges, targets, sessions } = await launch()
    const { id, target } = await running()
    const own = ask(target, 'one')
    // A sub-agent that failed still holds the request nothing waits on, until its agent is gone.
    target.apply({
      patches: [],
      effects: [{ kind: 'subagent', sessionId: 'sub', state: { kind: 'running' } }],
    })
    const child = sessions.list().find((summary) => summary.parentId === id)!.id
    const late = ask(targets.get('sub')!, 'two', { nonBlocking: true })
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'subagent',
          sessionId: 'sub',
          state: { kind: 'idle', stopReason: null, error: 'It failed', tokens: null },
        },
      ],
    } as unknown as Parameters<SessionTarget['apply']>[0])
    expect(sessions.summary(child).status).toBe('failed')
    expect(await waiting(child)).toEqual([1, ['tool-two']])
    exit()
    expect(await own.answer).toBe('cancelled')
    expect(await late.answer).toBe('cancelled')
    expect(await waiting(id)).toEqual([0, []])
    expect(await waiting(child)).toEqual([0, []])
    expect(badges.at(-1)).toBe(0)
  })

  it('takes one answer, and tells a later one that it was given elsewhere', async () => {
    const { sessions, running, ask, waiting, requestOf } = await launch()
    const { id, target } = await running()
    const { answer } = ask(target, 'one')
    const requestId = await requestOf(id, 'tool-one')
    const phone = { id: 'phone', name: 'Phone' }
    await sessions.respond(id, requestId, { optionId: 'yes' }, phone)
    expect(await answer).toEqual({ optionId: 'yes' } satisfies PermissionAnswer)
    expect(await waiting(id)).toEqual([0, []])
    expect(shown(sessions.summary(id))).toEqual(['running', false, 0])
    expect(() => sessions.respond(id, requestId, { optionId: 'no' })).toThrowError(
      expect.objectContaining({ data: { reason: ALREADY_ANSWERED, device: phone } }),
    )
  })

  it('clears a card whose request is gone once it is answered', async () => {
    const { sessions, running, waiting } = await launch()
    const { id, target } = await running()
    target.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'tool',
            id: 'left',
            title: 'Run left',
            toolKind: 'execute',
            status: 'pending',
            content: [],
            locations: [],
            rawInput: 'left',
            permission: { requestId: 'gone', options: [], risky: false },
            permissionResult: null,
          },
        },
      ],
      effects: [],
    })
    expect(await waiting(id)).toEqual([0, []])
    expect(() => sessions.respond(id, 'gone', { optionId: 'yes' })).toThrow()
    expect((await sessions.open(id)).entries.find((entry) => entry.id === 'left')).toMatchObject({
      permission: null,
      permissionResult: 'withdrawn',
    })
  })

  it("shows a sub-agent as waiting for its requests, not for its agent's word", async () => {
    const { sessions, running, ask, waiting, requestOf, targets } = await launch()
    const { id, target } = await running()
    const say = (state: SubagentState) =>
      target.apply({ patches: [], effects: [{ kind: 'subagent', sessionId: 'sub', state }] })
    say({ kind: 'running' })
    say({ kind: 'requires_action' })
    const child = sessions.list().find((summary) => summary.parentId === id)!.id
    expect(shown(sessions.summary(child))).toEqual(['running', false, 0])

    ask(targets.get('sub')!, 'one')
    expect(shown(sessions.summary(child))).toEqual(['awaiting_permission', true, 1])
    say({ kind: 'running' })
    expect(shown(sessions.summary(child))).toEqual(['awaiting_permission', true, 1])
    await sessions.respond(child, await requestOf(child, 'tool-one'), { optionId: 'yes' })
    expect(await waiting(child)).toEqual([0, []])
    say({ kind: 'requires_action' })
    expect(sessions.summary(child).status).toBe('running')
  })

  it('brings back after a restart only what its thread still asks', async () => {
    const before = await launch()
    const { id } = await before.running()
    const card = (title: string) =>
      before.sessions.decisionCreated(id, {
        title,
        context: '',
        options: ['a', 'b'].map((option) => ({
          id: option,
          label: option,
          summary: '',
          then: '',
          preview: { kind: 'artifact', artifactId: 'art', artifactVersion: 1, frame: option },
        })),
        compare: 'side',
        blocking: false,
        fallbackMarkdown: title,
        fallbackImages: [],
        blobs: [],
      })!.entryId
    const kept = card('Kept')
    before.endTurn()
    await expect.poll(() => before.sessions.summary(id).lastTurn).toBeTruthy()
    await before.stop()

    // The app ended before the index heard that another card had been answered.
    const file = path.join(dir, 'state', 'sessions.json')
    const index = JSON.parse(await readFile(file, 'utf8'))
    expect(index.sessions[0].waitingDecisions).toEqual([kept])
    index.sessions[0].waitingDecisions = [kept, 'gone']
    await writeFile(file, JSON.stringify(index))

    const { waiting, badges } = await launch()
    await expect.poll(() => waiting(id)).toEqual([1, [kept]])
    expect(badges.at(-1)).toBe(1)
  })

  it.each<AgentId>(['claude-code', 'codex', 'opencode', 'gemini', 'pi', 'cline'])(
    'takes what the history of an import from %s left open as over, and nothing newer',
    async (agentId) => {
      const before = await launch(undefined, agentId)
      const { id, target } = await before.running()
      before.ask(target, 'one')
      before.endTurn()
      await before.stop()
      const file = path.join(dir, 'state', 'sessions.json')
      const index = JSON.parse(await readFile(file, 'utf8'))
      index.sessions[0].imported = true
      await writeFile(file, JSON.stringify(index))

      const { sessions, targets, ask, waiting, endTurn } = await launch(undefined, agentId)
      void sessions.prompt(id, [{ type: 'text', text: 'Go on' }])
      await expect.poll(() => targets.has('acp-1')).toBe(true)
      const agent = targets.get('acp-1')!
      await expect.poll(() => sessions.summary(id).status).toBe('running')
      // While a turn runs, even a call the thread has had for long may ask.
      const during = ask(agent, 'one')
      expect(await waiting(id)).toEqual([1, ['tool-one']])
      during.abort.abort(new Error('taken back'))
      endTurn()
      await expect.poll(() => sessions.summary(id).status).toBe('ready')
      expect(await ask(agent, 'one').answer).toBe('cancelled')
      expect(await waiting(id)).toEqual([0, []])
      ask(agent, 'two')
      expect(await waiting(id)).toEqual([1, ['tool-two']])
    },
  )
})
