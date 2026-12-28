import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostMethod, SessionSummary } from '@shared/agent-host'
import { sessionKey } from '@shared/session-keys'
import type { SessionPagesApi } from '@shared/session-pages'
import type { SessionSnapshot, ThreadEntry } from '@shared/thread'
import { onHost } from '@renderer/lib/host-paths'
import { IDLE_MS, READ_LIMIT_MS, RETRY_MS } from './page-prefetch'

// The window's side of the kept pages, over a host and a disk of the test's own.

const HOST = 'a'.repeat(32)
const OTHER_HOST = 'b'.repeat(32)
const LOCAL = 'local'
const hostMock = vi.hoisted(() => vi.fn())
const askFollower = vi.hoisted(() => ({
  tell: null as ((method: string, answer: Promise<unknown>) => void) | null,
}))

vi.mock('@renderer/app/host-sessions', () => ({ hostListed: () => true }))
vi.mock('./bots', () => ({ useBotsStore: { getState: () => ({ byId: {}, homes: {} }) } }))

vi.mock('@renderer/lib/host', () => ({
  host: hostMock,
  errorCode: (error: { code?: string }) => error.code,
  errorMessage: (error: Error) => error.message,
  fromHost: (_hostId: string, _method: string, result: unknown) => result,
  followRemoteAsks: (follower: typeof askFollower.tell) => {
    askFollower.tell = follower
  },
  sessionHost: (sessionId: string) => (sessionId.startsWith('local') ? null : 'a'.repeat(32)),
}))

// Each test loads the stores anew, which a busy machine takes seconds for the first time.
vi.setConfig({ testTimeout: 30_000 })

const offline = Object.assign(new Error('offline'), { code: 'host_offline' })

const say = (id: string, text = id): ThreadEntry => ({
  kind: 'agent',
  id,
  markdown: text,
  attachments: [],
  streaming: false,
})

function snapshot(
  sessionId: string,
  seq: number,
  entries: ThreadEntry[],
  session: Partial<SessionSnapshot['session']> = {},
): SessionSnapshot {
  return {
    session: {
      id: sessionId,
      agentId: 'claude-code',
      projectPath: '/project',
      acpSessionId: null,
      status: 'ready',
      title: 'Session',
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: null,
      turnStartUsed: null,
      createdAt: 1,
      updatedAt: seq,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
      suggestion: null,
      ...session,
    },
    entries,
    seq,
    older: null,
    plan: null,
  }
}

const listed = (id: string, more: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    agentId: 'claude-code',
    projectPath: '/project',
    status: 'ready',
    attention: 'none',
    permissionCount: 0,
    createdAt: 1,
    updatedAt: 1,
    parentId: null,
    origin: 'user',
    archivedAt: null,
    pinnedAt: null,
    ...more,
  }) as SessionSummary

/** The disk, which outlives the window's modules. */
let disk: Map<
  string,
  { updatedAt: number; running: boolean; waiting: boolean; viewed: boolean; text: string }
>
let api: SessionPagesApi
let stop: (() => void) | undefined

async function launch(sessions: SessionSummary[]) {
  stop?.()
  vi.resetModules()
  const threads = await import('./threads')
  const pages = await import('./session-pages')
  const { useSessionsStore } = await import('./sessions')
  const setSessions = (next: SessionSummary[]): void =>
    useSessionsStore.setState({ byId: Object.fromEntries(next.map((s) => [s.id, s])) })
  setSessions(sessions)
  let hostWasListed = false
  const keeper = pages.keepSessionPages(api, () => hostWasListed)
  stop = keeper.stop
  return {
    ...threads,
    ...pages,
    keeper,
    setSessions,
    hostListed: () => {
      hostWasListed = true
      return keeper.listed(HOST)
    },
    replica: (id: string) => threads.useThreadsStore.getState().replicas[id],
  }
}

/** Requests for a snapshot that wait for the test's answer. */
let asked: { method: string; answer(page: SessionSnapshot): void; fail(error: unknown): void }[]

const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { kettu: { client: 'desktop' } })
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(run, 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  asked = []
  disk = new Map()
  api = {
    list: vi.fn(async () =>
      [...disk].map(([sessionId, { updatedAt, running, waiting }]) => ({
        sessionId,
        updatedAt,
        running,
        waiting,
      })),
    ),
    read: vi.fn(async (_hostId, id) => disk.get(id)?.text ?? null),
    save: vi.fn(async (_hostId, { sessionId, updatedAt, running, waiting, viewed, text }) => {
      disk.set(sessionId, { updatedAt, running, waiting, viewed, text })
      return true
    }),
    remove: vi.fn(async (_hostId, ids) => ids.forEach((id: string) => disk.delete(id))),
  }
  hostMock.mockImplementation((method: string) =>
    method === 'sessions.open' || method === 'sessions.snapshot'
      ? new Promise((answer, fail) => asked.push({ method, answer, fail }))
      : Promise.resolve(undefined),
  )
})
afterEach(() => {
  stop?.()
  stop = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Has the disk hold what an earlier run showed of `page`. */
async function keptBefore(page: SessionSnapshot): Promise<void> {
  const app = await launch([listed(page.session.id)])
  void app.focusSession(page.session.id)
  asked.shift()!.answer(page)
  await settle(2_000)
  expect(disk.has(page.session.id)).toBe(true)
}

describe('kept session pages', () => {
  it('uses bare disk keys per host but keeps the renderer identity inside a page', async () => {
    const key = sessionKey(HOST, 's1')
    const app = await launch([listed(key), listed('s1')])
    await app.keeper.save(HOST, snapshot(key, 2, [say('remote')]), true)
    expect([...disk.keys()]).toEqual(['s1'])
    expect(app.parsePage(key, disk.get('s1')!.text)?.session.id).toBe(key)
    expect(app.parsePage(sessionKey(OTHER_HOST, 's1'), disk.get('s1')!.text)).toBeNull()
    await app.hostListed()
    void app.focusSession(key)
    await settle()
    expect(api.read).toHaveBeenCalledWith(HOST, 's1')
    expect(app.replica(key)?.state?.order).toEqual(['remote'])
    expect(app.replica('s1')).toBeUndefined()
    app.setSessions([listed('s1')])
    expect(api.remove).toHaveBeenCalledWith(HOST, ['s1'])
  })

  it('reads an older bare page in the scope of the host that kept it', async () => {
    await keptBefore(snapshot('s1', 5, [say('before')]))
    const key = sessionKey(HOST, 's1')
    const app = await launch([listed(key)])
    void app.focusSession(key)
    await settle()
    expect(app.replica(key)?.state?.session.id).toBe(key)
    expect(app.replica(key)?.state?.order).toEqual(['before'])
    expect(app.replica('s1')).toBeUndefined()
  })

  it('shows a session opened before without its host, as after a restart offline', async () => {
    await keptBefore({ ...snapshot('s1', 5, [say('a'), say('b')]), older: 40 })
    const app = await launch([listed('s1')])
    void app.focusSession('s1')
    await settle()
    expect(app.replica('s1')).toMatchObject({ status: 'loading', kept: true, older: 40, seq: 0 })
    expect(app.replica('s1')!.state!.order).toEqual(['a', 'b'])
    // No page of history joins what may be out of date.
    expect(app.loadOlder('s1', true)).toBeUndefined()

    asked[0]!.fail(offline)
    await settle()
    expect(app.replica('s1')).toMatchObject({ status: 'error', kept: true })
    expect(app.replica('s1')!.state!.order).toEqual(['a', 'b'])
    // What a host that restarted says next follows on its own state, never on what was kept.
    app.receiveBatch({ sessionId: 's1', seq: 1, patches: [{ op: 'entry.add', entry: say('c') }] })
    await settle(400)
    expect(app.replica('s1')!.state!.order).toEqual(['a', 'b'])
  })

  it('gives way to the latest, whole, and follows on from its seq alone', async () => {
    await keptBefore(snapshot('s1', 5, [say('a'), say('b', 'old')]))
    const app = await launch([listed('s1')])
    void app.focusSession('s1')
    await settle()
    // One that follows on the kept seq waits, and the snapshot holds it already.
    app.receiveBatch({ sessionId: 's1', seq: 6, patches: [{ op: 'entry.add', entry: say('x') }] })
    app.receiveBatch({ sessionId: 's1', seq: 10, patches: [{ op: 'entry.add', entry: say('d') }] })
    await settle(400)
    expect(app.replica('s1')!.state!.order).toEqual(['a', 'b'])

    // The host took `a` back and restarted its count since.
    asked[0]!.answer({ ...snapshot('s1', 9, [say('b', 'new'), say('c')]), older: 3 })
    await settle(400)
    const replica = app.replica('s1')!
    expect(replica.kept).toBeUndefined()
    expect(replica).toMatchObject({ status: 'ready', older: 3 })
    expect(replica.state!.order.slice(0, 2)).toEqual(['b', 'c'])
    expect(replica.state!.order).not.toContain('a')
    expect(replica.state!.byId.b).toMatchObject({ markdown: 'new' })
  })

  it('takes the lower seq of a host that restarted', async () => {
    await keptBefore(snapshot('s1', 500, [say('a')]))
    const app = await launch([listed('s1')])
    void app.focusSession('s1')
    await settle()
    asked[0]!.answer(snapshot('s1', 1, [say('a'), say('b')]))
    await settle()
    expect(app.replica('s1')).toMatchObject({ status: 'ready', seq: 1 })
    app.receiveBatch({ sessionId: 's1', seq: 2, patches: [{ op: 'entry.add', entry: say('c') }] })
    await settle(400)
    expect(app.replica('s1')!.state!.order).toEqual(['a', 'b', 'c'])
  })

  it('never lets a slow disk cover what the host answered', async () => {
    await keptBefore(snapshot('s1', 5, [say('old')]))
    const { text } = disk.get('s1')!
    let read!: (text: string) => void
    vi.mocked(api.read).mockImplementation(() => new Promise((resolve) => (read = resolve)))
    const app = await launch([listed('s1')])
    void app.focusSession('s1')
    asked[0]!.answer(snapshot('s1', 9, [say('new')]))
    await settle()
    read(text)
    await settle()
    expect(app.replica('s1')!.state!.order).toEqual(['new'])
    expect(app.replica('s1')!.kept).toBeUndefined()
  })

  it('offers nothing to approve until the host says it still waits', async () => {
    const permission = { requestId: 'r1', options: [] }
    const tool = {
      kind: 'tool',
      id: 't1',
      title: 'Run',
      status: 'pending',
      permission,
    } as unknown as ThreadEntry
    const card = {
      kind: 'file_access',
      id: 'f1',
      source: 'fallback',
      outcome: null,
      dismissed: false,
    } as unknown as ThreadEntry
    const decision = { kind: 'decision', id: 'd1', status: 'waiting' } as unknown as ThreadEntry
    const page = snapshot('s1', 5, [say('a'), tool, card, decision], {
      status: 'awaiting_permission',
      turnStartedAt: 3,
    })
    await keptBefore(page)
    const app = await launch([listed('s1', { status: 'awaiting_permission' })])
    void app.focusSession('s1')
    await settle()
    const shown = app.replica('s1')!.state!
    expect(shown.order).toEqual(['a', 't1'])
    expect(shown.byId.t1).toMatchObject({ permission: null })
    expect(shown.session.status).toBe('running')
    asked[0]!.answer(page)
    await settle()
    expect(app.replica('s1')!.state!.byId.t1).toMatchObject({ permission })
  })

  it('keeps error notice text and holds other waiting entry kinds until the snapshot', async () => {
    const app = await launch([listed('s1')])
    const waiting = [
      { kind: 'tool', id: 'tool', permission: {} },
      { kind: 'decision', id: 'decision', blocking: true, status: 'waiting', answer: null },
      { kind: 'notice', id: 'stopped', cause: 'agent_stopped' },
      { kind: 'notice', id: 'credit', cause: 'out_of_credit' },
      { kind: 'notice', id: 'failed', cause: 'turn_failed' },
      { kind: 'notice', id: 'conversion', cause: 'protocol_conversion_failed' },
      { kind: 'notice', id: 'resume', cause: 'update_resume_blocked' },
      { kind: 'notice', id: 'error', severity: 'error', cause: 'imported_replica' },
      { kind: 'browser_origin', id: 'browser', decision: null },
      { kind: 'control_ask', id: 'control', outcome: null },
      { kind: 'device_access', id: 'device', decision: null },
      { kind: 'surface_access', id: 'surface', decision: null },
      { kind: 'computer_app', id: 'app', decision: null },
      { kind: 'computer_setup', id: 'setup', outcome: null },
      { kind: 'file_access', id: 'file', source: 'tool', outcome: null },
      { kind: 'file_access', id: 'fallback', source: 'fallback', outcome: null, dismissed: false },
      { kind: 'project_mcp', id: 'mcp', decision: null },
      { kind: 'project_hooks', id: 'hooks', decision: null },
      { kind: 'problem_report', id: 'report', outcome: null },
      { kind: 'market_publish', id: 'publish', outcome: null },
      { kind: 'settings_change', id: 'settings', asked: true, outcome: null },
      { kind: 'routine_change', id: 'routine', outcome: null },
      { kind: 'mcp_change', id: 'mcp-change', outcome: null },
      { kind: 'extension_change', id: 'extension', outcome: null },
      { kind: 'bot_change', id: 'bot', outcome: null },
      { kind: 'bot_target_access', id: 'target', outcome: null },
      { kind: 'bot_work_request', id: 'work', permission: {} },
      { kind: 'bot_channel_reply', id: 'reply', state: 'waiting' },
      { kind: 'bot_ssh_access', id: 'ssh', outcome: null },
      { kind: 'ssh_access', id: 'ssh-access', outcome: null },
      { kind: 'ssh_exec', id: 'ssh-exec', phase: 'pending_exec', outcome: null },
      { kind: 'memory', id: 'memory', status: 'proposed' },
      { kind: 'genui', id: 'genui', status: 'active' },
      { kind: 'genui', id: 'genui-waiting', status: 'waiting' },
      { kind: 'genui', id: 'genui-error', status: 'error' },
      { kind: 'genui', id: 'genui-submitted', status: 'submitted' },
      { kind: 'genui', id: 'genui-dismissed', status: 'dismissed' },
    ] as unknown as ThreadEntry[]
    const page = snapshot('s1', 5, waiting)

    const shown = app.shownPage(page, listed('s1'))
    expect(shown.entries.map((entry) => entry.id)).toEqual([
      'tool',
      'stopped',
      'credit',
      'failed',
      'conversion',
      'resume',
      'error',
      'genui-submitted',
      'genui-dismissed',
    ])
    expect(shown.entries[0]).toMatchObject({ kind: 'tool', id: 'tool', permission: null })
    expect(shown.entries.slice(1, 7).every((entry) => entry.kind === 'notice')).toBe(true)
    expect(page.entries).toHaveLength(waiting.length)

    await keptBefore(page)
    const reopened = await launch([listed('s1')])
    void reopened.focusSession('s1')
    await settle()
    expect(reopened.replica('s1')!.state!.order).toEqual(shown.entries.map((entry) => entry.id))
    asked[0]!.answer(page)
    await settle()
    expect(reopened.replica('s1')!.state!.order).toEqual(waiting.map((entry) => entry.id))
  })

  it('hides host-only queue and ephemeral state from a kept page', async () => {
    const app = await launch([listed('s1')])
    const tool = {
      kind: 'tool',
      id: 'tool',
      title: 'Run',
      toolKind: 'execute',
      status: 'in_progress',
      content: [],
      locations: [],
      permission: null,
      permissionResult: null,
    } as unknown as ThreadEntry
    const agent: ThreadEntry = {
      kind: 'agent',
      id: 'reply',
      markdown: 'work',
      attachments: [],
      streaming: true,
    }
    const page = snapshot('s1', 5, [agent, tool], {
      queue: [{ id: 'q1', content: [], at: 1 }],
      queuePaused: true,
      pendingInterSession: [{} as never],
      mcpChanged: ['server'],
      projectConfigSkipped: {} as never,
      computer: {} as never,
      background: [{} as never],
      waitingBackground: true,
      modelWait: { since: 1 },
      pendingProvider: { provider: null, sameProtocol: false },
      cacheDrop: {} as never,
      suggestion: 'next',
      suggestionSkippedReason: {} as never,
      heldOutside: true,
      extensionUi: { statuses: [], widgets: [] },
      rewound: { turns: 2 },
      swarm: {} as never,
      context: {} as never,
      sideChat: {
        route: 'none',
        answerAgent: null,
        entries: [],
        queue: [{} as never],
        canSteer: true,
      },
      interrupted: { at: 1, reason: 'restart' },
    })

    const shown = app.shownPage(page, listed('s1', { status: 'ready' }))

    expect(shown.session).toMatchObject({
      queue: [],
      queuePaused: false,
      pendingInterSession: [],
      mcpChanged: [],
      projectConfigSkipped: null,
      computer: null,
      background: [],
      waitingBackground: false,
      modelWait: null,
      pendingProvider: null,
      cacheDrop: null,
      suggestion: null,
      suggestionSkippedReason: null,
      heldOutside: false,
      extensionUi: null,
      rewound: null,
      swarm: null,
      context: undefined,
      sideChat: { queue: [], canSteer: false },
      interrupted: null,
    })
    expect(shown.entries[0]).toMatchObject({ kind: 'agent', streaming: false })
    expect(shown.entries[1]).toMatchObject({ kind: 'tool', status: 'cancelled' })
  })

  it.each([
    ['cut short', (text: string) => text.slice(0, 40)],
    ['no JSON', () => 'nothing'],
    ['of another version', (text: string) => text.replace('"v":1', '"v":2')],
    ['another session', (text: string) => text.replace('"id":"s1"', '"id":"s2"')],
  ])('takes a page that is %s for none, and deletes it', async (_what, damage) => {
    await keptBefore(snapshot('s1', 5, [say('a')]))
    disk.get('s1')!.text = damage(disk.get('s1')!.text)
    const app = await launch([listed('s1')])
    void app.focusSession('s1')
    await settle()
    expect(app.replica('s1')).toMatchObject({ status: 'loading', state: null })
    expect(disk.size).toBe(0)
    asked[0]!.answer(snapshot('s1', 6, [say('a')]))
    await settle()
    expect(app.replica('s1')).toMatchObject({ status: 'ready' })
  })

  it('keeps the latest page alone, and one at work once a minute until it stops', async () => {
    const app = await launch([listed('s1', { status: 'running' })])
    void app.focusSession('s1')
    asked[0]!.answer({ ...snapshot('s1', 1, [say('c')], { status: 'running' }), older: 2 })
    await settle(2_000)
    expect(api.save).toHaveBeenCalledTimes(1)
    for (let seq = 2; seq < 22; seq++) {
      app.receiveBatch({
        sessionId: 's1',
        seq,
        patches: [{ op: 'entry.appendText', id: 'c', text: '.' }],
      })
      await settle(1_000)
    }
    expect(api.save).toHaveBeenCalledTimes(1)
    app.receiveBatch({
      sessionId: 's1',
      seq: 22,
      patches: [{ op: 'session.update', changes: { status: 'ready' } }],
    })
    await settle(3_000)
    expect(api.save).toHaveBeenCalledTimes(2)
    expect(app.parsePage('s1', disk.get('s1')!.text)).toMatchObject({ older: 2, seq: 22 })
  })

  it('leaves nothing of a session archived or removed, the page still to be written too', async () => {
    const app = await launch([listed('s1'), listed('s2'), listed('s3')])
    for (const id of ['s1', 's2']) {
      void app.focusSession(id)
      asked.pop()!.answer(snapshot(id, 1, [say('a')]))
    }
    await settle(2_000)
    expect([...disk.keys()].sort()).toEqual(['s1', 's2'])
    void app.focusSession('s3')
    asked.pop()!.answer(snapshot('s3', 1, [say('a')]))
    await settle()
    await app.hostListed()
    app.setSessions([listed('s1', { archivedAt: 9 })])
    await settle(120_000)
    expect([...disk.keys()]).toEqual([])
  })

  it('deletes what went while the app was closed, once the host said so', async () => {
    await keptBefore(snapshot('s1', 5, [say('a')]))
    const app = await launch([])
    app.setSessions([listed('s9')])
    await settle()
    expect(disk.size).toBe(1)
    await app.hostListed()
    expect(disk.size).toBe(0)
  })

  it("never keeps or reads this computer's own sessions", async () => {
    const app = await launch([listed(LOCAL)])
    void app.focusSession(LOCAL)
    asked[0]!.answer(snapshot(LOCAL, 1, [say('a')]))
    await settle(120_000)
    expect(api.read).not.toHaveBeenCalled()
    expect(api.save).not.toHaveBeenCalled()
  })
})

describe('reading ahead', () => {
  /** A host whose answers the test gives, over the same disk. */
  async function reader(sessions: SessionSummary[], slow = false) {
    const app = await launch(sessions)
    const { PagePrefetch } = await import('./page-prefetch')
    const reads: {
      id: string
      hostId: string
      cancelled: boolean
      answer(): void
      fail(error: unknown): void
    }[] = []
    const held = new Set(slow ? sessions.map(({ id }) => id) : [])
    const shown = new Map([[HOST, sessions]])
    const allSessions = (): SessionSummary[] => [...shown.values()].flat()
    const prefetch = new PagePrefetch({
      sessions: (hostId) => shown.get(hostId) ?? [],
      botMains: (hostId) =>
        new Set(
          (shown.get(hostId) ?? [])
            .filter(({ origin }) => origin === 'bot_main')
            .map(({ id }) => id),
        ),
      kept: (hostId) => api.list(hostId),
      followed: (id: string) => app.replica(id) !== undefined,
      read: (hostId, id) => {
        const read: {
          id: string
          hostId: string
          cancelled: boolean
          answer(): void
          fail(error: unknown): void
        } = {
          id,
          hostId,
          cancelled: false,
          answer: () => {},
          fail: () => {},
        }
        const answer = new Promise<SessionSnapshot>((resolve, reject) => {
          read.fail = reject
          const updatedAt = (shown.get(hostId) ?? []).find((s) => s.id === id)?.updatedAt ?? 0
          read.answer = () => resolve(snapshot(id, updatedAt, [say(`of ${id}`)]))
          if (!held.has(id)) read.answer()
        })
        reads.push(read)
        return {
          answer,
          cancel: () => {
            read.cancelled = true
            read.fail(new Error('given up'))
          },
        }
      },
      save: (hostId, page, state) => app.keeper.save(hostId, page, false, state),
      now: Date.now,
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (timer) => clearTimeout(timer as never),
    })
    const list = (next: SessionSummary[], hostId = HOST): void => {
      shown.set(hostId, next)
      app.setSessions(allSessions())
      prefetch.changed()
    }
    const addHost = (hostId: string, next: SessionSummary[], hostSlow = false): void => {
      shown.set(hostId, next)
      if (hostSlow) for (const { id } of next) held.add(id)
      app.setSessions(allSessions())
    }
    return {
      app,
      prefetch,
      reads,
      list,
      addHost,
      ids: () => reads.map(({ id }) => id),
      readHosts: () => reads.map(({ hostId }) => hostId),
    }
  }
  const user = (method: HostMethod = 'sessions.open') => {
    let done!: () => void
    const answer = new Promise<void>((resolve) => (done = resolve))
    return { method, answer, done }
  }

  it('reads the likely ones, which then open without the host', async () => {
    const t = await reader([
      listed('old', { updatedAt: 3 }),
      listed('new', { updatedAt: 9 }),
      listed('main-a-old', {
        updatedAt: 1,
        origin: 'bot_main',
        bot: { botId: 'bot1', role: 'main' },
      }),
      listed('main-a-new', {
        updatedAt: 5,
        origin: 'bot_main',
        bot: { botId: 'bot1', role: 'main' },
      }),
      listed('main-b-old', {
        updatedAt: 2,
        origin: 'bot_main',
        bot: { botId: 'bot2', role: 'main' },
      }),
      listed('main-b-new', {
        updatedAt: 6,
        origin: 'bot_main',
        bot: { botId: 'bot2', role: 'main' },
      }),
      ...Array.from({ length: 23 }, (_, i) => listed(`other-${i}`, { updatedAt: 100 - i })),
      listed('done', { updatedAt: 2, attention: 'unread' }),
      listed('works', { updatedAt: 3, status: 'running' }),
      listed('asks', { updatedAt: 1, status: 'awaiting_permission', permissionCount: 1 }),
      listed('gone', { updatedAt: 99, archivedAt: 5 }),
      listed('sub', { updatedAt: 99, parentId: 'new', origin: 'subagent' }),
    ])
    t.prefetch.opened(HOST)
    await settle(1_000)
    expect(t.reads).toEqual([])
    await settle(5_000)
    expect(t.ids()).toHaveLength(30)
    expect(t.ids().slice(0, 5)).toEqual(['asks', 'works', 'done', 'main-b-new', 'main-a-new'])
    expect(t.ids()).toContain('new')
    expect(t.ids()).toContain('old')
    expect(t.ids()).not.toContain('main-a-old')
    expect(t.ids()).not.toContain('main-b-old')

    const app = await launch([listed('old')])
    void app.focusSession('old')
    await settle()
    expect(app.replica('old')).toMatchObject({ kept: true })
    expect(app.replica('old')!.state!.order).toEqual(['of old'])
  })

  it('reads 30 of a host at most', async () => {
    const t = await reader(Array.from({ length: 40 }, (_, i) => listed(`s${i}`, { updatedAt: i })))
    t.prefetch.opened(HOST)
    await settle(30_000)
    expect(t.reads).toHaveLength(30)
    expect(t.ids()).not.toContain('s9')
  })

  it('gives way to the user at once, and goes on after a rest', async () => {
    const t = await reader([listed('a', { updatedAt: 2 }), listed('b')], true)
    t.prefetch.opened(HOST)
    await settle(2_000)
    expect(t.ids()).toEqual(['a'])
    const click = user()
    t.prefetch.asks(click.method, click.answer)
    expect(t.reads[0]!.cancelled).toBe(true)
    await settle(60_000)
    expect(t.reads).toHaveLength(1)
    click.done()
    await settle(1_500)
    expect(t.reads).toHaveLength(1)
    await settle(500)
    expect(t.ids()).toEqual(['a', 'a'])
    // One at a time.
    await settle(1_000)
    expect(t.reads).toHaveLength(2)
    t.reads[1]!.answer()
    await settle()
    expect(t.ids()).toEqual(['a', 'a', 'b'])
  })

  it('rests each slow host for ten minutes, while others read and network or reconnect retries', async () => {
    const t = await reader([listed('a')], true)
    t.addHost(OTHER_HOST, [listed('b')], true)
    t.prefetch.opened(HOST)
    t.prefetch.opened(OTHER_HOST)
    await settle(IDLE_MS)
    expect(t.readHosts()).toEqual([HOST])
    await settle(READ_LIMIT_MS - 100)
    expect(t.reads[0]!.cancelled).toBe(false)
    await settle(100)
    expect(t.reads[0]!.cancelled).toBe(true)
    t.list([listed('a', { updatedAt: 5 })])
    await settle(IDLE_MS)
    expect(t.readHosts()).toEqual([HOST, OTHER_HOST])
    await settle(READ_LIMIT_MS)
    expect(t.reads[1]!.cancelled).toBe(true)
    await settle(IDLE_MS)
    await settle(RETRY_MS - READ_LIMIT_MS - 2 * IDLE_MS - 1)
    expect(t.reads).toHaveLength(2)
    await settle(1)
    expect(t.readHosts()).toEqual([HOST, OTHER_HOST, HOST])
    await settle(READ_LIMIT_MS)
    expect(t.reads[2]!.cancelled).toBe(true)
    await settle(IDLE_MS)
    expect(t.readHosts()).toEqual([HOST, OTHER_HOST, HOST, OTHER_HOST])
    await settle(READ_LIMIT_MS)
    expect(t.reads[3]!.cancelled).toBe(true)
    await settle(IDLE_MS)
    t.prefetch.networkChanged()
    await settle(IDLE_MS)
    expect(t.readHosts()).toEqual([HOST, OTHER_HOST, HOST, OTHER_HOST, HOST])
    await settle(READ_LIMIT_MS)
    expect(t.reads[4]!.cancelled).toBe(true)
    await settle(IDLE_MS)
    expect(t.readHosts()).toEqual([HOST, OTHER_HOST, HOST, OTHER_HOST, HOST, OTHER_HOST])
    await settle(READ_LIMIT_MS)
    expect(t.reads[5]!.cancelled).toBe(true)
    await settle(IDLE_MS)
    t.prefetch.closed(HOST)
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    expect(t.readHosts()).toEqual([HOST, OTHER_HOST, HOST, OTHER_HOST, HOST, OTHER_HOST, HOST])
    await settle(READ_LIMIT_MS)
    expect(t.reads[6]!.cancelled).toBe(true)
    await settle(IDLE_MS)
    expect(t.readHosts()).toHaveLength(7)
    t.prefetch.closed(OTHER_HOST)
    t.prefetch.opened(OTHER_HOST)
    await settle(IDLE_MS)
    expect(t.readHosts()).toEqual([
      HOST,
      OTHER_HOST,
      HOST,
      OTHER_HOST,
      HOST,
      OTHER_HOST,
      HOST,
      OTHER_HOST,
    ])
  })

  it('stops with the connection', async () => {
    const t = await reader([listed('a')], true)
    t.prefetch.opened(HOST)
    await settle(2_000)
    t.prefetch.closed(HOST)
    expect(t.reads[0]!.cancelled).toBe(true)
    await settle(20 * 60_000)
    expect(t.reads).toHaveLength(1)
  })

  it('puts a read that took too long behind other sessions after reconnecting', async () => {
    const t = await reader([listed('slow', { updatedAt: 2 })], true)
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    expect(t.ids()).toEqual(['slow'])
    await settle(READ_LIMIT_MS)
    expect(t.reads[0]!.cancelled).toBe(true)

    t.list([listed('slow', { updatedAt: 2 }), listed('next')])
    await settle(IDLE_MS)
    expect(t.ids()).toEqual(['slow'])
    t.prefetch.closed(HOST)
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    expect(t.ids()).toEqual(['slow', 'next'])
    await settle(IDLE_MS)
    expect(t.ids()).toEqual(['slow', 'next', 'slow'])
    t.reads[2]!.answer()
    await settle()
    await settle(RETRY_MS - 20_000)
    expect(t.ids()).toEqual(['slow', 'next', 'slow'])
  })

  it('reads again what changed, and one at work only once it stops', async () => {
    const t = await reader([listed('a'), listed('w', { status: 'running' })])
    t.prefetch.opened(HOST)
    await settle(5_000)
    expect(t.ids()).toEqual(['w', 'a'])
    expect(disk.get('w')).toMatchObject({ running: true, waiting: false })
    t.list([listed('a', { updatedAt: 4 }), listed('w', { status: 'running', updatedAt: 8 })])
    await settle(5_000)
    expect(t.ids()).toEqual(['w', 'a', 'a'])
    expect(disk.get('a')!.updatedAt).toBe(4)
    t.list([listed('a', { updatedAt: 4 }), listed('w', { updatedAt: 8 })])
    await settle(5_000)
    expect(t.ids()).toEqual(['w', 'a', 'a', 'w'])
    expect(disk.get('w')).toMatchObject({ running: false, waiting: false })
    await settle(60 * 60_000)
    expect(t.reads).toHaveLength(4)

    const restarted = await reader([
      listed('a', { updatedAt: 4 }),
      listed('w', { updatedAt: 8, status: 'awaiting_permission', permissionCount: 1 }),
    ])
    restarted.prefetch.opened(HOST)
    await settle(IDLE_MS)
    expect(restarted.ids()).toEqual(['w'])
    expect(disk.get('w')).toMatchObject({ running: false, waiting: true })

    restarted.list([
      listed('a', { updatedAt: 4 }),
      listed('w', { updatedAt: 8, status: 'running' }),
    ])
    await settle(IDLE_MS)
    expect(restarted.ids()).toEqual(['w', 'w'])
    restarted.list([
      listed('a', { updatedAt: 4 }),
      listed('w', { updatedAt: 8, status: 'awaiting_permission', permissionCount: 1 }),
    ])
    await settle(IDLE_MS)
    expect(restarted.ids()).toEqual(['w', 'w', 'w'])
  })

  it('does not retry a refused snapshot until the session changes or reconnects', async () => {
    const t = await reader([listed('chat')], true)
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    t.reads[0]!.fail(new Error('refused'))
    await settle()

    await settle(RETRY_MS + IDLE_MS)
    expect(t.reads).toHaveLength(1)

    t.list([listed('chat', { updatedAt: 2 })])
    await settle(IDLE_MS)
    expect(t.reads).toHaveLength(2)
    t.reads[1]!.fail(new Error('refused again'))
    await settle()

    t.prefetch.closed(HOST)
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    expect(t.reads).toHaveLength(3)
  })

  it('leaves a host alone once there is no room for more', async () => {
    const t = await reader([listed('a', { updatedAt: 2 }), listed('b')])
    vi.mocked(api.save).mockResolvedValue(false)
    t.prefetch.opened(HOST)
    await settle(60_000)
    expect(t.ids()).toEqual(['a'])
  })

  it('keeps nothing of a session archived while it was read', async () => {
    const t = await reader([listed('a')], true)
    t.prefetch.opened(HOST)
    await settle(2_000)
    t.list([listed('a', { archivedAt: 1 })])
    t.reads[0]!.answer()
    await settle(5_000)
    expect(disk.size).toBe(0)
  })

  it('sends other hosts nothing but requests for a snapshot, given up for the user', async () => {
    const remote = onHost(HOST, '/project')
    const sent: [string, string, unknown][] = []
    const cancel = vi.fn()
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      kettu: {
        client: 'desktop',
        sessionPages: api,
        hosts: {
          cancellable: (hostId: string, method: string, params: { sessionId: string }) => {
            sent.push([hostId, method, params])
            const { sessionId } = params
            const answer =
              sessionId === 'b' ? new Promise(() => {}) : snapshot(sessionId, 1, [say('a')])
            return { answer: Promise.resolve(answer), cancel }
          },
        },
      },
    })
    await launch([
      listed('a', { projectPath: remote, updatedAt: 2 }),
      listed('b', { projectPath: remote }),
      listed(LOCAL, { updatedAt: 9 }),
    ])
    const { initSessionPages } = await import('@renderer/app/session-pages')
    const pages = initSessionPages()!
    pages.opened(HOST)
    await settle(2_500)
    expect(sent).toEqual([
      [HOST, 'sessions.snapshot', { sessionId: 'a' }],
      [HOST, 'sessions.snapshot', { sessionId: 'b' }],
    ])
    expect(hostMock).not.toHaveBeenCalled()
    expect(disk.get('a')).toMatchObject({ viewed: false })
    askFollower.tell!('sessions.watch', new Promise(() => {}))
    expect(cancel).not.toHaveBeenCalled()
    askFollower.tell!('sessions.prompt', new Promise(() => {}))
    expect(cancel).toHaveBeenCalledTimes(1)
    pages.closed(HOST)
  })
})
