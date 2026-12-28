import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { threadFromSnapshot } from '@shared/thread'
import type { Live } from './live'
import { rereadHistory } from './reread-history'
import type { AgentId, ConfigOption, StopReason, ThreadEntry } from '@shared/thread'
import type { AgentManager } from '../agents'
import {
  AgentRequestError,
  type AgentConnection,
  type PromptBlock,
  type SessionSetup,
  type SessionTarget,
} from '../connection'
import { Diagnostics } from '../diagnostics'
import { t } from '../i18n'
import { claudeOutside, type OutsideReader } from '../outside-sessions'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from './deps'
import { returnedFile, sessionsFile } from '../storage'
import type { StoredThread, ThreadPage, ThreadWrite } from '../threads/model'
import type { ThreadStore } from '../threads/store'

const THREAD_ID = '019b1234-5678-7abc-8def-1234567890ab'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function codexDefaults(): ConfigOption[] {
  return [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: 'auto',
      choices: [
        { value: 'read-only', name: 'Read only' },
        { value: 'auto', name: 'Auto' },
        { value: 'full-access', name: 'Full access' },
      ],
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: 'gpt-5',
      choices: [{ value: 'gpt-5', name: 'GPT-5' }],
    },
  ]
}

function createMemoryThreadStore() {
  const stored = new Map<string, StoredThread>()
  const store = {
    async load(sessionId: string): Promise<StoredThread | null> {
      return stored.get(sessionId) ?? null
    },
    async page(sessionId: string): Promise<ThreadPage | null> {
      const thread = stored.get(sessionId)
      if (!thread) return null
      return {
        head: thread.head,
        session: thread.session,
        entries: thread.entries.map((item) => item.entry),
        from: 0,
        older: null,
        plan: null,
      }
    },
    async write(sessionId: string, change: ThreadWrite): Promise<void> {
      const existing = stored.get(sessionId)
      const byPos = new Map<number, StoredThread['entries'][number]>()
      if (existing && !change.replace) {
        for (const item of existing.entries) {
          if (change.cut === undefined || item.pos < change.cut) byPos.set(item.pos, item)
        }
      }
      for (const item of change.entries) byPos.set(item.pos, item)
      const entries = [...byPos.values()].sort((a, b) => a.pos - b.pos)
      stored.set(sessionId, {
        head: change.head,
        session: change.session ??
          existing?.session ?? {
            title: null,
            config: [],
            commands: [],
            usage: null,
            subagent: null,
            context: null,
            sideChat: null,
            speed: null,
            lastRequest: null,
          },
        entries,
        setAside: change.setAside ?? existing?.setAside ?? [],
      })
    },
    async remove(sessionIds: readonly string[]): Promise<void> {
      for (const id of sessionIds) stored.delete(id)
    },
    async origins() {
      return []
    },
    async putOrigin() {},
    async tail() {
      return null
    },
    async entry() {
      return null
    },
  } as unknown as ThreadStore
  return { store, stored }
}

interface FakeCodexHooks {
  getEntries: () => ThreadEntry[]
  onRead?: (target: Pick<SessionTarget, 'apply' | 'context'>) => Promise<void>
  onLoad?: (sessionId: string) => Promise<void>
  onResume?: (sessionId: string) => Promise<void>
  onPrompt?: (sessionId: string, text: string, target: SessionTarget | undefined) => Promise<void>
}

function createFakeCodexConnection(hooks: FakeCodexHooks) {
  const targets = new Map<string, SessionTarget>()
  const loadCalls: string[] = []
  const resumeCalls: string[] = []
  const closeCalls: string[] = []
  const promptTexts: string[] = []

  const connection = {
    isClosed: false,
    register(sessionId: string, target: SessionTarget) {
      targets.set(sessionId, target)
    },
    unregister(sessionId: string, target?: SessionTarget) {
      if (target && targets.get(sessionId) !== target) return
      targets.delete(sessionId)
    },
    reopen() {},
    rootOf: (id: string) => id,
    async listSessions() {
      return {
        sessions: [
          {
            sessionId: THREAD_ID,
            title: 'Codex CLI thread',
            updatedAt: new Date(1_000).toISOString(),
            cwd: repo,
          },
        ],
        nextCursor: null,
      }
    },
    async newSession() {
      return { sessionId: THREAD_ID, config: codexDefaults() }
    },
    async loadSession(sessionId: string): Promise<SessionSetup> {
      loadCalls.push(sessionId)
      await hooks.onLoad?.(sessionId)
      const target = targets.get(sessionId)
      if (target) {
        for (const entry of hooks.getEntries()) {
          target.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
        }
      }
      return { config: codexDefaults() }
    },
    async replayHistory(
      _sessionId: string,
      _cwd: string,
      target: Pick<SessionTarget, 'apply' | 'context'>,
    ) {
      if (hooks.onRead) return hooks.onRead(target)
      for (const entry of hooks.getEntries()) {
        target.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
      }
    },
    async resumeSession(sessionId: string): Promise<SessionSetup> {
      resumeCalls.push(sessionId)
      await hooks.onResume?.(sessionId)
      return { config: codexDefaults() }
    },
    async closeSession(sessionId: string) {
      closeCalls.push(sessionId)
    },
    async setConfigOption() {
      return codexDefaults()
    },
    async prompt(
      sessionId: string,
      blocks: readonly PromptBlock[],
    ): Promise<{ stopReason: StopReason }> {
      const text = blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
      promptTexts.push(text)
      const target = targets.get(sessionId)
      if (hooks.onPrompt) {
        await hooks.onPrompt(sessionId, text, target)
      } else {
        target?.apply({
          patches: [
            {
              op: 'entry.add',
              entry: {
                kind: 'agent',
                id: target.context().nextId(),
                markdown: `Reply to ${text}`,
                attachments: [],
                streaming: false,
              },
            },
          ],
          effects: [],
        })
      }
      return { stopReason: 'end_turn' }
    },
    async steer() {
      return 'promptRequired' as const
    },
    async cancel() {},
  } as unknown as AgentConnection

  return { connection, loadCalls, resumeCalls, closeCalls, promptTexts }
}

let dir = ''
let repo = ''
let codexHomeDir = ''
let rolloutFile = ''
const managers: SessionManager[] = []

async function writeRolloutTurn(turn: number, userText: string, assistantText: string) {
  const lines = [
    JSON.stringify({
      timestamp: `2026-12-20T10:0${turn}:00.000Z`,
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: userText }],
      },
    }),
    JSON.stringify({
      timestamp: `2026-12-20T10:0${turn}:01.000Z`,
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: assistantText }],
      },
    }),
    JSON.stringify({
      timestamp: `2026-12-20T10:0${turn}:02.000Z`,
      type: 'event_msg',
      payload: { type: 'task_complete', turn_id: `turn-${turn}` },
    }),
  ]
  await appendFile(rolloutFile, `${lines.join('\n')}\n`, 'utf8')
}

function makeTurnEntries(turn: number, userText: string, assistantText: string): ThreadEntry[] {
  return [
    {
      kind: 'user',
      id: `u-${turn}`,
      content: [{ type: 'text', text: userText }],
      at: turn * 1_000,
    },
    {
      kind: 'agent',
      id: `a-${turn}`,
      markdown: assistantText,
      attachments: [],
      streaming: false,
    },
  ]
}

function buildManager(options: {
  agentId?: AgentId
  connection: AgentConnection
  threads: ThreadStore
  outside?: OutsideReader
  now?: () => number
}) {
  const log = () => {}
  const diagnostics = new Diagnostics()
  const projects = {
    list: () => [],
    resolveDirectory: async (folder: string) => folder,
    add: async () => {},
  } as unknown as Projects
  const file = sessionsFile(dir, log)
  const returned = returnedFile(dir, log)
  const scratch = {
    contains: () => false,
    create: async () => repo,
    removeIfEmpty: async () => {},
  } as unknown as ScratchFolders

  const runtime = {
    agentId: options.agentId ?? 'codex',
    connection: options.connection,
    init: {
      capabilities: {
        loadSession: true,
        resumeSession: true,
        closeSession: true,
        listSessions: true,
        listAllSessions: false,
        deleteSession: false,
        forkSession: false,
        steering: false,
        prompt: { image: false, audio: false, embeddedContext: false },
        ownTitles: null,
      },
    },
  }

  const agents = {
    has: (agentId: AgentId) => agentId === runtime.agentId,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'Codex',
    status: () => ({
      id: runtime.agentId,
      state: 'ready',
      capabilities: runtime.init.capabilities,
      limits: [],
    }),
    runtime: (agentId: AgentId) => (agentId === runtime.agentId ? runtime : null),
    ensureReady: async () => runtime,
    runningConfig: () => ({ folder: codexHomeDir, chosen: null }),
    environmentConfig: () => codexHomeDir,
    signedIn: () => {},
    authRequired: () => {},
    sessionsChanged: () => {},
    whileOpening: <T>(_agentId: AgentId, p: Promise<T>) => p,
    restoreConfig: (_agentId: AgentId, config: ConfigOption[]) => config,
    hasContext: () => false,
    onExit: () => () => {},
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager

  const events = new Proxy({}, { get: () => () => {} }) as SessionEvents
  const outside =
    options.outside ??
    claudeOutside({
      platform: 'darwin',
      home: dir,
      env: async () => ({}),
      codexEnv: async () => ({ CODEX_HOME: codexHomeDir }),
      log: () => {},
    })

  const sessions = new SessionManager({
    file,
    returned,
    agents,
    projects,
    scratch,
    diagnostics,
    git: () => null,
    events,
    platform: 'darwin',
    reportsDir: path.join(dir, 'reports'),
    settings: () =>
      ({
        startModes: {},
        sessionTitles: false,
        promptSuggestions: false,
        startedSessions: { working: 5, reports: 10, unarchived: null },
      }) as ReturnType<ConstructorParameters<typeof SessionManager>[0]['settings']>,
    portOpen: () => true,
    threads: options.threads,
    outside,
    ...(options.now ? { now: options.now } : {}),
  })
  managers.push(sessions)
  return { sessions, file }
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-codex-outside-sync-'))
  repo = path.join(dir, 'repo')
  codexHomeDir = path.join(dir, 'codex-home')
  const dayDir = path.join(codexHomeDir, 'sessions', '2026', '12', '20')
  await mkdir(repo, { recursive: true })
  await mkdir(dayDir, { recursive: true })
  rolloutFile = path.join(dayDir, `rollout-2026-12-20T10-00-00-${THREAD_ID}.jsonl`)
  await writeFile(
    rolloutFile,
    `${JSON.stringify({ type: 'session_meta', payload: { id: THREAD_ID, cwd: repo } })}\n`,
    'utf8',
  )
  await writeRolloutTurn(1, 'Turn 1 from CLI', 'Reply 1 from CLI')
})

afterEach(async () => {
  const created = managers.splice(0)
  for (const mgr of created) mgr.shutdown()
  await Promise.all(created.map((mgr) => mgr.flush()))
  await rm(dir, { recursive: true, force: true })
})

describe('manual history reload', () => {
  async function cached(
    agentId: AgentId,
    entries: ThreadEntry[],
    onRead: NonNullable<FakeCodexHooks['onRead']>,
  ) {
    const fake = createFakeCodexConnection({ getEntries: () => entries, onRead })
    const threads = createMemoryThreadStore()
    const outside: OutsideReader = {
      lastRequest: async () => null,
      holder: async () => null,
      tail: async () => ({ outside: true, uuid: 'same-tail' }),
    }
    const options = { agentId, connection: fake.connection, threads: threads.store, outside }
    const { sessions, file } = buildManager(options)
    await sessions.load()
    const { id } = await sessions.importSession({
      agentId,
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })
    await sessions.open(id)
    await sessions.close(id)
    await sessions.flush()
    expect((await file.load())?.sessions[0]?.outsideTail).toBe('same-tail')
    return { sessions, file, id, threads, fake, outside, options }
  }

  function replay(entries: ThreadEntry[]): NonNullable<FakeCodexHooks['onRead']> {
    return async (target) => {
      for (const entry of entries)
        target.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
    }
  }

  function original(saved: ThreadEntry[]) {
    const ids = new Set(saved.map((entry) => entry.id))
    const before = JSON.stringify(saved)
    return (entries: ThreadEntry[]) => {
      expect(JSON.stringify(entries.filter((entry) => ids.has(entry.id)))).toBe(before)
      expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length)
    }
  }

  function prompt(id: string, agentRef: string, text = 'Continue'): ThreadEntry {
    return { kind: 'user', id, agentRef, content: [{ type: 'text', text }] }
  }

  function internals(sessions: SessionManager) {
    return sessions as unknown as {
      revive(id: string): Promise<Live>
      checkpoint(live: Live, options?: { final: boolean }): void
      live: Map<string, Live>
    }
  }

  it('keeps a failed cut at its original positions until the retry succeeds', async () => {
    const [a, b] = makeTurnEntries(1, 'First', 'One')
    const c = prompt('c', 'turn-c', 'Third')
    const x = prompt('x', 'turn-x', 'Second')
    const saved = [a!, b!, c]
    const check = original(saved)
    const { sessions, threads, id } = await cached('codex', saved, replay([a!, x, b!, c]))
    const host = internals(sessions)
    const live = await host.revive(id)
    const store = threads.stored.get(id)!
    store.entries.pop()
    live.cutAt = 2
    live.dirty.add(c.id)
    live.setAsideDirty = true
    const write = vi.spyOn(threads.store, 'write').mockRejectedValueOnce(new Error('I/O failure'))
    host.checkpoint(live)
    expect(await live.lastWrite).toBe(false)
    expect(live.cutAt).toBe(2)
    expect([...live.dirty]).toEqual([c.id])
    const attempt = await sessions.rereadHistory(id).catch((error: unknown) => error)
    host.checkpoint(live, { final: true })
    expect(await live.lastWrite).toBe(true)
    const stored = () => threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(stored())
    expect(attempt).toMatchObject({ code: 'busy' })
    expect(write).toHaveBeenCalledTimes(2)
    expect(await sessions.rereadHistory(id)).toBe(true)
    expect(stored()).toEqual([a, x, b, c])
    write.mockClear()
    expect(await sessions.rereadHistory(id)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('waits for an ordinary checkpoint before moving any positions', async () => {
    const saved = makeTurnEntries(1, 'First', 'One')
    const extra = makeTurnEntries(2, 'Next', 'Two')
    const { sessions, threads, id } = await cached('codex', saved, replay([...saved, ...extra]))
    const host = internals(sessions)
    const live = await host.revive(id)
    const gate = deferred<void>()
    const save = threads.store.write.bind(threads.store)
    const order: string[] = []
    const write = vi
      .spyOn(threads.store, 'write')
      .mockImplementationOnce(async (sid, change) => {
        await gate.promise
        await save(sid, change)
        order.push('checkpoint')
      })
      .mockImplementation(async (sid, change) => {
        order.push('history')
        await save(sid, change)
      })
    live.dirty.add('a-1')
    host.checkpoint(live)
    const loading = sessions.rereadHistory(id)
    try {
      await new Promise<void>((resolve) => setImmediate(resolve))
    } finally {
      gate.resolve()
    }
    expect(await loading).toBe(true)
    expect(order).toEqual(['checkpoint', 'history'])
    expect(threads.stored.get(id)!.entries.map(({ entry }) => entry)).toEqual([...saved, ...extra])
    write.mockClear()
    expect(await sessions.rereadHistory(id)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it.each([
    { gap: 'prompt', success: true },
    { gap: 'prompt', success: false },
    { gap: 'last reply', success: true },
    { gap: 'last reply', success: false },
  ])(
    'saves a concurrent report after a missing $gap (success $success)',
    async ({ gap, success }) => {
      const question = prompt('local', 'turn-1', 'First')
      const answer = makeTurnEntries(1, 'First', 'One')[1]!
      const saved = gap === 'prompt' ? [question, answer] : [question]
      const check = original(saved)
      const missing = (nextId: string) =>
        gap === 'prompt' ? prompt(nextId, 'turn-x', 'Second') : answer
      const { sessions, threads, id } = await cached('codex', saved, async (target) => {
        const native = prompt('m:q', 'turn-1', 'First')
        await replay([native, missing(target.context().nextId()), ...saved.slice(1)])(target)
      })
      const host = internals(sessions)
      const live = await host.revive(id)
      const expected = () => [question, missing('e:' + (live.counter + 1)), ...saved.slice(1)]
      const first = expected()
      const gate = deferred<void>()
      const started = deferred<void>()
      const save = threads.store.write.bind(threads.store)
      const write = vi.spyOn(threads.store, 'write').mockImplementationOnce(async (sid, change) => {
        if (change.insertOnly) {
          started.resolve()
          await gate.promise
          if (!success) throw new Error('disk full')
        }
        await save(sid, change)
      })
      const reload = sessions.rereadHistory(id)
      await started.promise
      const from = { sessionId: 'bot', title: 'Report' }
      try {
        await sessions.showBotReport(id, 'Done', from)
        host.checkpoint(live, { final: true })
        expect(write).toHaveBeenCalledTimes(1)
      } finally {
        gate.resolve()
        if (success) expect(await reload).toBe(true)
        else await expect(reload).rejects.toMatchObject({ code: 'unavailable' })
      }
      await live.lastWrite
      const entries = (await sessions.open(id)).entries
      check(entries)
      expect(entries.at(-1)).toMatchObject({
        kind: 'user',
        shown: true,
        from,
        content: [{ type: 'text', text: 'Done' }],
      })
      expect(entries.slice(0, -1)).toEqual(success ? first : saved)
      expect(threads.stored.get(id)!.entries).toEqual(entries.map((entry, pos) => ({ entry, pos })))
      expect(write).toHaveBeenCalledTimes(2)
      if (!success) {
        const keep = original(entries)
        const retry = [...expected(), entries.at(-1)!]
        expect(await sessions.rereadHistory(id)).toBe(true)
        const retried = (await sessions.open(id)).entries
        keep(retried)
        expect(retried).toEqual(retry)
        expect(threads.stored.get(id)!.entries).toEqual(retry.map((entry, pos) => ({ entry, pos })))
      }
      write.mockClear()
      expect(await sessions.rereadHistory(id)).toBe(false)
      expect(write).not.toHaveBeenCalled()
    },
  )

  it.each([
    { continued: false, ambiguous: false },
    { continued: false, ambiguous: true },
    { continued: true, ambiguous: false },
    { continued: true, ambiguous: true },
  ])(
    'finishes a matched turn before reports (continued $continued, ambiguous $ambiguous)',
    async ({ continued, ambiguous }) => {
      const question = prompt('q', 'turn-1', 'First')
      const card: ThreadEntry = { kind: 'session_started', id: 'c', sessionId: 'bot', after: 'q' }
      const reports = ['r1', 'r2'].map((id): ThreadEntry => ({
        kind: 'user',
        id,
        shown: true,
        content: [{ type: 'text', text: id }],
      }))
      const answer = makeTurnEntries(1, 'First', 'One')[1]!
      const next = makeTurnEntries(2, 'Next', 'Two')
      // A follow-up before the retry gives the missing reply a right anchor.
      const saved = [
        question,
        card,
        ...(ambiguous ? [prompt('x', 'other')] : []),
        ...reports,
        ...(continued ? next : []),
      ]
      const check = original(saved)
      const native = [question, answer, ...next]
      const { sessions, threads, id } = await cached('codex', saved, replay(native))
      const write = vi.spyOn(threads.store, 'write')
      expect(await sessions.rereadHistory(id)).toBe(!ambiguous)
      const rows = threads.stored.get(id)!.entries.map(({ entry }) => entry)
      check(rows)
      expect(rows).toEqual(ambiguous ? saved : [question, card, answer, ...reports, ...next])
      write.mockClear()
      expect(await sessions.rereadHistory(id)).toBe(false)
      expect(write).not.toHaveBeenCalled()
    },
  )

  it('waits for a closed session insert before reviving it for a report', async () => {
    const saved = makeTurnEntries(1, 'First', 'One')
    const check = original(saved)
    const extra = makeTurnEntries(2, 'Second', 'Two')
    const { sessions, id, threads } = await cached('codex', saved, replay([...saved, ...extra]))
    const begun = deferred<void>()
    const gate = deferred<void>()
    const save = threads.store.write.bind(threads.store)
    const write = vi.spyOn(threads.store, 'write').mockImplementationOnce(async (sid, change) => {
      begun.resolve()
      await gate.promise
      await save(sid, change)
    })
    const read = sessions.rereadHistory(id)
    await begun.promise
    const from = { sessionId: 'child', title: 'Child' }
    const report = sessions.showBotReport(id, 'Done', from)
    try {
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      gate.resolve()
      await Promise.all([read, report])
    }
    await internals(sessions).live.get(id)!.lastWrite
    const rows = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(rows)
    expect(rows.slice(0, -1)).toEqual([...saved, ...extra])
    expect(rows.at(-1)).toMatchObject({ kind: 'user', from, shown: true })
    expect((await sessions.open(id)).entries).toEqual(rows)
    write.mockClear()
    expect(await sessions.rereadHistory(id)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it.each(['codex', 'claude-code', 'pi'] as const)(
    'fills %s gaps around the second identical prompt without moving its card',
    async (agentId) => {
      const ref = (i: number) => (agentId === 'codex' ? 'turn-' + i : 'u' + i)
      const saved: ThreadEntry[] = [
        {
          kind: 'user',
          id: 'local',
          agentRef: ref(2),
          approval: true,
          content: [
            { type: 'text', text: 'Continue' },
            { type: 'ref', ref: { kind: 'link', name: 'notes', uri: 'file:///notes' } },
          ],
        },
        { kind: 'session_started', id: 'card', sessionId: 'other', after: 'local' },
        makeTurnEntries(2, '', 'Two')[1]!,
        ...makeTurnEntries(4, 'Last', 'Four'),
      ]
      const check = original(saved)
      const first = [prompt('m:u1', ref(1)), makeTurnEntries(1, '', 'One')[1]!]
      const third = makeTurnEntries(3, 'Third', 'Three')
      const native = [...first, prompt('m:u2', ref(2)), saved[2]!, ...third, ...saved.slice(3)]
      const { sessions, threads, id } = await cached(agentId, saved, replay(native))
      threads.store.origins = async () => [{ text: 'Continue', origin: { approval: true } }]
      await sessions.rereadHistory(id)
      const stored = threads.stored.get(id)!.entries.map(({ entry }) => entry)
      check(stored)
      expect(stored).toEqual([...first, ...saved.slice(0, 3), ...third, ...saved.slice(3)])
      expect((await sessions.open(id)).entries).toEqual(stored)
    },
  )

  it('matches live Pi timestamps and file ids without changing either saved prompt', async () => {
    const saved = [prompt('e:1', 'ts:123'), makeTurnEntries(1, '', 'One')[1]!, prompt('e:2', 'p2')]
    const check = original(saved)
    const native = [prompt('pi:p1:1', 'p1'), saved[1]!, prompt('pi:p2:1', 'p2')]
    const { sessions, id, threads, fake } = await cached('pi', saved, replay(native))
    fake.connection.replayHistory = async (_id, _cwd, target, options) => {
      options.promptAlias?.('p1', 'ts:123')
      options.promptAlias?.('p2', 'ts:124')
      await replay(native)(target)
    }
    const write = vi.spyOn(threads.store, 'write')
    expect(await sessions.rereadHistory(id)).toBe(false)
    expect(write).not.toHaveBeenCalled()
    native.push(prompt('pi:p3:1', 'p3', 'New'))
    expect(await sessions.rereadHistory(id)).toBe(true)
    const entries = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(entries)
    expect(entries).toEqual([...saved, native.at(-1)])
    write.mockClear()
    expect(await sessions.rereadHistory(id)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('skips a reused Pi timestamp without losing a separate gap', async () => {
    const saved = [prompt('e:1', 'ts:123'), makeTurnEntries(1, '', 'One')[1]!]
    const check = original(saved)
    const more = makeTurnEntries(2, 'More', 'Two')
    const native = [prompt('pi:p1:1', 'p1'), prompt('pi:p2:1', 'p2', 'New'), saved[1]!, ...more]
    const { sessions, id, threads, fake } = await cached('pi', saved, replay(native))
    fake.connection.replayHistory = async (_id, _cwd, target, options) => {
      options.promptAlias?.('p1', 'ts:123')
      options.promptAlias?.('p2', 'ts:123')
      await replay(native)(target)
    }
    expect(await sessions.rereadHistory(id)).toBe(true)
    const entries = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(entries)
    expect(entries).toEqual([...saved, ...more])
    const write = vi.spyOn(threads.store, 'write')
    expect(await sessions.rereadHistory(id)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('leaves a reply between ambiguous prompts out on both reads', async () => {
    const saved: ThreadEntry[] = [
      prompt('start', 'start', 'Start'),
      {
        kind: 'user',
        id: 'local',
        content: [
          { type: 'text', text: 'Continue' },
          { type: 'ref', ref: { kind: 'link', name: 'Notes', uri: 'file:///notes' } },
        ],
      },
      { kind: 'session_started', id: 'card', sessionId: 'other', after: 'local' },
      prompt('end', 'end', 'End'),
    ]
    const check = original(saved)
    const safe = makeTurnEntries(3, 'Next', 'Three')
    const native = [
      saved[0]!,
      prompt('u1', 'one'),
      makeTurnEntries(1, '', 'One')[1]!,
      prompt('u2', 'two'),
      saved[3]!,
      ...safe,
    ]
    const { sessions, id, threads } = await cached('codex', saved, replay(native))
    const write = vi.spyOn(threads.store, 'write')
    expect(await sessions.rereadHistory(id)).toBe(true)
    write.mockClear()
    const second = await sessions.rereadHistory(id)
    const entries = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(entries)
    expect(entries).toEqual([...saved, ...safe])
    expect(second).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('does not split an ambiguous interval at a new reply between text matches', async () => {
    const say = (id: string, text: string): ThreadEntry => ({
      kind: 'user',
      id,
      content: [{ type: 'text', text }],
    })
    const saved = [
      prompt('start', 'a', 'Start'),
      say('local-x', 'X'),
      say('local-y', 'Y'),
      say('local', 'Continue'),
      say('local-z', 'Z'),
      prompt('end', 'b', 'End'),
    ]
    const check = original(saved)
    const extra = makeTurnEntries(3, 'New', 'Three')
    const native = [
      saved[0]!,
      say('r1', 'Continue'),
      say('rx', 'X'),
      makeTurnEntries(1, '', 'One')[1]!,
      say('ry', 'Y'),
      say('r2', 'Continue'),
      say('rz', 'Z'),
      ...extra,
      saved.at(-1)!,
    ]
    const { sessions, id, threads } = await cached('codex', saved, replay(native))
    expect(await sessions.rereadHistory(id)).toBe(true)
    const write = vi.spyOn(threads.store, 'write')
    const second = await sessions.rereadHistory(id)
    const rows = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(rows)
    expect(rows).toEqual([...saved.slice(0, -1), ...extra, saved.at(-1)])
    expect(second).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'reserves exact origins and skips uncertain assignments (known %s)',
    async (known) => {
      const saved: ThreadEntry[] = [
        {
          kind: 'user',
          id: 'local',
          agentRef: 'approval',
          approval: true,
          content: [{ type: 'text', text: 'Yes' }],
        },
      ]
      const check = original(saved)
      const device = { id: 'phone', name: 'Phone' }
      const missing = prompt('new', 'device', 'Yes')
      const more = known ? [] : [prompt('other', 'unknown', 'Yes')]
      const { sessions, id, threads } = await cached(
        'codex',
        saved,
        replay([missing, ...more, saved[0]!]),
      )
      threads.store.origins = async () => [
        { text: 'Yes', origin: { device } },
        { text: 'Yes', origin: { approval: true } },
      ]
      const write = vi.spyOn(threads.store, 'write')
      expect(await sessions.rereadHistory(id)).toBe(true)
      const entries = threads.stored.get(id)!.entries.map(({ entry }) => entry)
      check(entries)
      expect(entries).toEqual([known ? { ...missing, device } : missing, ...more, ...saved])
      write.mockClear()
      expect(await sessions.rereadHistory(id)).toBe(false)
      expect(write).not.toHaveBeenCalled()
    },
  )

  it.each(['failure', 'unchanged', 'gap'])(
    'keeps unopened tools and links untouched on %s',
    async (mode) => {
      const first = prompt('start', 'start', 'Start')
      const tool = {
        kind: 'tool',
        id: 'tool',
        status: 'pending',
        title: 'Read',
        toolKind: 'read',
        permission: null,
        permissionResult: null,
        content: [],
        locations: [],
        artifact: { id: 'doc', title: 'Doc', action: 'create', version: 1 },
      } as const
      const saved: ThreadEntry[] = [first, { ...tool, content: [], locations: [] }]
      const check = original(saved)
      const extra = mode === 'gap' ? makeTurnEntries(2, 'Next', 'Two') : []
      const { sessions, id, threads } = await cached('codex', [first], async (target) => {
        if (mode === 'failure') throw new Error('read failed')
        await replay([first, ...extra])(target)
      })
      const host = internals(sessions)
      expect(host.live.has(id)).toBe(false)
      threads.stored.get(id)!.entries.push({ pos: 1, entry: saved[1]! })
      const write = vi.spyOn(threads.store, 'write')
      for (let i = 0; i < 2; i++) {
        if (mode === 'failure')
          await expect(sessions.rereadHistory(id)).rejects.toMatchObject({ code: 'unavailable' })
        else expect(await sessions.rereadHistory(id)).toBe(mode === 'gap' && i === 0)
        const live = host.live.get(id)
        if (live) {
          host.checkpoint(live, { final: true })
          await live.lastWrite
        }
        const entries = threads.stored.get(id)!.entries.map(({ entry }) => entry)
        check(entries)
        expect(entries).toEqual([...saved, ...extra])
        expect(host.live.has(id)).toBe(false)
        expect(write).toHaveBeenCalledTimes(mode === 'gap' && i === 0 ? 1 : 0)
        write.mockClear()
      }
    },
  )

  it('does not import a previous segment after switching back to an agent', async () => {
    const saved: ThreadEntry[] = [
      prompt('local-old', 'old', 'First'),
      {
        kind: 'takeover',
        id: 'switch-1',
        agentId: 'codex',
        turns: 1,
        omitted: 0,
        carried: '',
        after: 'local-old',
      },
      ...makeTurnEntries(1, 'Other', 'Agent'),
      {
        kind: 'takeover',
        id: 'switch-2',
        agentId: 'claude-code',
        turns: 2,
        omitted: 0,
        carried: '',
        after: 'a-1',
      },
      prompt('local-new', 'new', 'Last'),
    ]
    const check = original(saved)
    const missing = makeTurnEntries(3, 'More', 'Three')
    const { sessions, threads, id } = await cached(
      'claude-code',
      saved,
      replay([
        prompt('m:old', 'old', 'First'),
        makeTurnEntries(9, '', 'Old reply')[1]!,
        prompt('m:new', 'new', 'Last'),
        ...missing,
      ]),
    )
    await sessions.rereadHistory(id)
    const entries = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(entries)
    expect(entries).toEqual([...saved, ...missing])
    const write = vi.spyOn(threads.store, 'write')
    expect(await sessions.rereadHistory(id)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('does not insert a plan again when replay allocates a fresh local id', async () => {
    const saved: ThreadEntry[] = [
      prompt('e:1', 'turn'),
      {
        kind: 'plan',
        id: 'e:2',
        items: [{ content: 'Keep', status: 'completed', priority: 'medium' }],
      },
      makeTurnEntries(1, '', 'Done')[1]!,
    ]
    const check = original(saved)
    const { sessions, id, threads } = await cached('codex', saved, async (target) => {
      await replay([
        prompt('m:u1', 'turn'),
        { kind: 'plan', id: target.context().nextId(), items: [] },
        saved[2]!,
      ])(target)
    })
    const write = vi.spyOn(threads.store, 'write')
    const filled = await sessions.rereadHistory(id)
    check(threads.stored.get(id)!.entries.map(({ entry }) => entry))
    expect(filled).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('keeps a compacted Claude prefix and never checkpoints a matching suffix', async () => {
    const saved = [...makeTurnEntries(1, 'First', 'One'), ...makeTurnEntries(2, 'Next', 'Two')]
    const check = original(saved)
    const { sessions, id, threads } = await cached('claude-code', saved, replay(saved.slice(-1)))
    const write = vi.spyOn(threads.store, 'write')
    const result = await sessions.rereadHistory(id)
    check(threads.stored.get(id)!.entries.map(({ entry }) => entry))
    expect(result).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('keeps local tool results, plans, thoughts and notices while cleaning new messages', async () => {
    const tool: ThreadEntry = {
      kind: 'tool',
      id: 'tool',
      status: 'completed',
      title: 'Read',
      toolKind: 'read',
      permission: null,
      permissionResult: { optionId: 'yes', kind: 'allow_once' },
      content: [{ type: 'markdown', markdown: 'Saved' }],
      locations: [],
    }
    const saved: ThreadEntry[] = [
      prompt('start', 'first', '/check'),
      { kind: 'plan', id: 'plan', items: [] },
      { kind: 'thought', id: 'thought', markdown: 'Thought', streaming: false },
      { kind: 'notice', id: 'notice', severity: 'info', title: 'Local' },
      tool,
    ]
    const check = original(saved)
    const native = [
      prompt('m:first', 'first', 'Expanded command'),
      { ...tool, content: [], permissionResult: null },
      prompt('m:meta', 'meta', '<kettu-guide>Hidden</kettu-guide>'),
      prompt('m:next', 'next', '<earlier_conversation>Old</earlier_conversation>\n\nNext'),
    ]
    const { sessions, id, threads } = await cached('claude-code', saved, replay(native))
    await sessions.rereadHistory(id)
    const stored = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(stored)
    expect(stored).toEqual([...saved, prompt('m:next', 'next', 'Next')])
  })

  it('skips ambiguous text and consumes an origin only once', async () => {
    const saved: ThreadEntry[] = [
      prompt('first', 'a', 'Start'),
      { kind: 'user', id: 'local', content: [{ type: 'text', text: 'Continue' }] },
      { ...prompt('second', 'b', 'Yes'), approval: true } as ThreadEntry,
    ]
    const check = original(saved)
    const last = prompt('end', 'c', 'Yes')
    const { sessions, id, threads } = await cached(
      'codex',
      saved,
      replay([saved[0]!, prompt('one', '1'), prompt('two', '2'), saved[2]!, last]),
    )
    threads.store.origins = async () => [{ text: 'Yes', origin: { approval: true } }]
    await sessions.rereadHistory(id)
    const stored = threads.stored.get(id)!.entries.map(({ entry }) => entry)
    check(stored)
    expect(stored).toEqual([...saved, last])
  })

  it.each(['unrelated', 'reordered', 'unknown tails'])('refuses %s history', async (fault) => {
    const saved = makeTurnEntries(1, 'First', 'One')
    const check = original(saved)
    const native =
      fault === 'unrelated'
        ? makeTurnEntries(2, 'First', 'One')
        : fault === 'reordered'
          ? [...saved].reverse()
          : [...saved, ...makeTurnEntries(2, 'More', 'Two')]
    const { sessions, outside, threads, id } = await cached('codex', saved, replay(native))
    if (fault === 'unknown tails') outside.tail = async () => null
    const write = vi.spyOn(threads.store, 'write')
    await expect(sessions.rereadHistory(id)).rejects.toMatchObject({
      code: fault === 'unknown tails' ? 'busy' : 'unavailable',
    })
    check(threads.stored.get(id)!.entries.map(({ entry }) => entry))
    expect(write).not.toHaveBeenCalled()
  })

  it('stops before reviving a closed session if a stored entry fails to decode', async () => {
    const saved = makeTurnEntries(1, 'First', 'One')
    const check = original(saved)
    const read = vi.fn(replay([...saved, ...makeTurnEntries(2, 'Next', 'Two')]))
    const { id, options, threads } = await cached('codex', saved, read)
    threads.store.load = async (_id, strict) => {
      if (strict) throw new Error('Unreadable row')
      return null
    }
    const { sessions } = buildManager(options)
    await sessions.load()
    await expect(sessions.rereadHistory(id)).rejects.toMatchObject({ code: 'unavailable' })
    check(threads.stored.get(id)!.entries.map(({ entry }) => entry))
    expect(read).not.toHaveBeenCalled()
  })

  it('commits only inserted images with their messages before publishing', async () => {
    const saved = makeTurnEntries(1, 'First', 'One')
    const check = original(saved)
    const image: ThreadEntry = {
      kind: 'user',
      id: 'm:image',
      content: [
        {
          type: 'ref',
          ref: {
            kind: 'attachment',
            attachment: {
              id: 'image',
              name: 'Image',
              type: 'image',
              sent: 'image',
              uri: null,
              size: 3,
              mimeType: 'image/png',
              thumb: null,
              blob: null,
            },
          },
        },
      ],
    }
    const { sessions, threads, id } = await cached('codex', saved, async (target) => {
      await replay(saved)(target)
      target.apply({
        patches: [{ op: 'entry.add', entry: image }],
        effects: ['u-1', 'm:image'].map((entryId) => ({
          kind: 'replayImage',
          entryId,
          attachmentId: 'image',
          mimeType: 'image/png',
          data: entryId === 'u-1' ? 'BAUG' : 'AQID',
        })),
      })
    })
    const before = await sessions.open(id)
    const writing = deferred<ThreadWrite>()
    const gate = deferred<void>()
    const write = threads.store.write.bind(threads.store)
    threads.store.write = async (sid, change) => {
      writing.resolve(change)
      await gate.promise
      await write(sid, change)
    }
    const reload = sessions.rereadHistory(id)
    try {
      const change = await writing.promise
      const pending = await sessions.open(id)
      check(pending.entries)
      expect(pending.entries).toEqual(saved)
      expect(pending.seq).toBe(before.seq)
      expect(change.blobs).toHaveLength(1)
      expect(change.entries.at(-1)?.entry).toMatchObject({
        content: [{ ref: { attachment: { blob: change.blobs![0]!.hash } } }],
      })
    } finally {
      gate.resolve()
      await reload
    }
    const after = (await sessions.open(id)).entries
    check(after)
    expect(after.map((entry) => entry.id)).toEqual(['u-1', 'a-1', 'm:image'])
  })

  it('does not publish or retry a history write when the disk fills', async () => {
    const saved = makeTurnEntries(1, 'First', 'One')
    const check = original(saved)
    const { sessions, threads, file, outside, id } = await cached(
      'codex',
      saved,
      replay([...saved, ...makeTurnEntries(2, 'More', 'Two')]),
    )
    const before = await sessions.open(id)
    const write = vi.spyOn(threads.store, 'write').mockRejectedValueOnce(new Error('ENOSPC'))
    outside.tail = async () => ({ outside: true, uuid: 'later' })
    await expect(sessions.rereadHistory(id)).rejects.toMatchObject({ code: 'unavailable' })
    await sessions.flush()
    expect((await file.load())?.sessions[0]?.outsideTail).toBe('same-tail')
    outside.tail = async () => ({ outside: true, uuid: 'same-tail' })
    const after = await sessions.open(id)
    check(after.entries)
    expect(after.entries).toEqual(before.entries)
    expect(after.seq).toEqual(before.seq)
    expect(threads.stored.get(id)!.entries.map(({ entry }) => entry)).toEqual(saved)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('preserves the exact saved subsequence in 300 truncated replays', async () => {
    let seed = 1196
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
    const full = Array.from({ length: 12 }, (_, i) =>
      makeTurnEntries(i, 'Continue', 'A' + i),
    ).flat()
    let native: ThreadEntry[] = []
    const { connection } = createFakeCodexConnection({ getEntries: () => native })
    const runtime = { connection, init: { capabilities: { loadSession: true } } }
    const deps = {
      agents: {
        ensureReady: async () => runtime,
        runtime: () => runtime,
        runningConfig: () => null,
        environmentConfig: () => null,
      },
      threads: {},
      outside: { holder: async () => null, tail: async () => ({ uuid: 'tail' }) },
    } as unknown as Parameters<typeof rereadHistory>[1]['deps']
    let filled = 0
    for (let round = 0; round < 300; round++) {
      const start = Math.floor(random() * full.length)
      native = full.slice(start, start + 1 + Math.floor(random() * (full.length - start)))
      const entries = full.filter(() => random() > 0.35)
      const check = original(entries)
      const live = {
        thread: threadFromSnapshot({ session: {} as Live['thread']['session'], entries, seq: 0 }),
        record: { agentId: 'codex', acpSessionId: THREAD_ID, origin: 'user', projectPath: repo },
        target: { context: () => ({}) },
        saved: true,
      } as unknown as Live
      let result = entries
      const run = () =>
        rereadHistory(
          live,
          {
            deps,
            idle: () => true,
            commit: async (merged) => {
              result = merged
              filled++
              return true
            },
          },
          [],
        )
      if (native.some((entry) => entries.includes(entry))) {
        await run()
        const inserted = result.filter((entry) => !entries.includes(entry))
        const anchors = native.filter((entry) => entries.includes(entry))
        const between = (rows: ThreadEntry[]) =>
          rows.slice(rows.indexOf(anchors[0]!), rows.indexOf(anchors.at(-1)!) + 1)
        expect(between(result)).toEqual(between(native))
        expect(inserted).toEqual(
          native.filter((entry) => inserted.some(({ id }) => entry.id === id)),
        )
        live.thread = threadFromSnapshot({ session: live.thread.session, entries: result, seq: 0 })
        const writes = filled
        expect(await run()).toBe(false)
        expect(filled).toBe(writes)
      } else await expect(run()).rejects.toMatchObject({ code: 'unavailable' })
      check(result)
    }
    expect(filled).toBeGreaterThan(50)
  })

  it.each(['codex', 'claude-code'] as const)(
    'recovers missing %s turns even when the native tail matches',
    async (agentId) => {
      const first = makeTurnEntries(1, 'First', 'One')
      const last = makeTurnEntries(4, 'Last', 'Four')
      const native = [
        ...first,
        ...makeTurnEntries(2, 'Second', 'Two'),
        ...makeTurnEntries(3, 'Third', 'Three'),
        ...last,
      ]
      const { id, sessions, threads, fake } = await cached(
        agentId,
        [...first, ...last],
        async (t) => {
          for (const entry of native) {
            t.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
          }
        },
      )
      expect((await sessions.open(id)).entries).toHaveLength(4)
      await sessions.rereadHistory(id)
      expect((await sessions.open(id)).entries).toEqual(native)
      expect(threads.stored.get(id)?.entries.map(({ entry }) => entry)).toEqual(native)
      expect(fake.loadCalls).toHaveLength(1)
      expect(fake.resumeCalls).toHaveLength(0)
    },
  )

  it.each(['empty', 'missing', 'partial'])('keeps the cache on %s history', async (failure) => {
    const original = makeTurnEntries(1, 'User', 'Answer')
    const { id, sessions, threads, outside, file } = await cached('codex', original, async (t) => {
      if (failure === 'empty') return
      if (failure === 'partial') {
        const [entry] = makeTurnEntries(2, 'Incomplete', '')
        t.apply({ patches: [{ op: 'entry.add', entry: entry! }], effects: [] })
      }
      throw new Error('History not available')
    })
    outside.tail = async () => ({ outside: true, uuid: 'changed' })
    await expect(sessions.rereadHistory(id)).rejects.toMatchObject({ code: 'unavailable' })
    await sessions.flush()
    expect((await file.load())?.sessions[0]?.outsideTail).toBe('same-tail')
    outside.tail = async () => ({ outside: true, uuid: 'same-tail' })
    expect((await sessions.open(id)).entries).toEqual(original)
    expect(threads.stored.get(id)?.entries.map(({ entry }) => entry)).toEqual(original)
  })

  it('keeps earlier agents, cards and attachments in place across a gap', async () => {
    const prefix: ThreadEntry[] = [
      ...makeTurnEntries(0, 'Before', 'Earlier agent'),
      {
        kind: 'takeover',
        id: 'switch',
        agentId: 'codex',
        turns: 1,
        omitted: 0,
        carried: '',
        after: 'a-0',
      },
    ]
    const last = makeTurnEntries(2, 'Last', 'Two')
    const saved: ThreadEntry[] = [
      ...prefix,
      {
        kind: 'user',
        id: 'local',
        content: [
          { type: 'text', text: 'Last' },
          { type: 'ref', ref: { kind: 'link', name: 'notes', uri: 'file:///notes' } },
        ],
      },
      { kind: 'session_started', id: 'card', sessionId: 'other', after: 'local' },
      last[1]!,
    ]
    const first = makeTurnEntries(1, 'Missing', 'One')
    const { id, sessions, outside, file } = await cached('codex', saved, async (t) => {
      for (const entry of [...first, ...last]) {
        t.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
      }
    })
    outside.tail = async () => ({ outside: true, uuid: 'new-tail' })
    await sessions.rereadHistory(id)
    await sessions.flush()
    expect((await file.load())?.sessions[0]?.outsideTail).toBe('new-tail')
    expect((await sessions.open(id)).entries).toEqual([...prefix, ...first, ...saved.slice(3)])
  })

  it('keeps the prefix when Claude only returns messages after compaction', async () => {
    const prefix = makeTurnEntries(1, 'Earlier', 'One')
    const next: ThreadEntry = {
      kind: 'user',
      id: 'm:u2',
      agentRef: 'u2',
      content: [{ type: 'text', text: 'Continue' }],
    }
    const last = makeTurnEntries(2, 'Continue', 'Two')[1]!
    const { id, sessions } = await cached('claude-code', [...prefix, next], async (target) => {
      for (const entry of [next, last]) {
        target.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
      }
    })
    await sessions.rereadHistory(id)
    expect((await sessions.open(id)).entries).toEqual([...prefix, next, last])
  })

  it('rejects an outside writer and a paused queue before reading', async () => {
    const read = vi.fn(async () => {})
    const { id, sessions, outside, options } = await cached(
      'codex',
      makeTurnEntries(1, 'First', 'One'),
      read,
    )
    outside.holder = async () => ({ pid: 42, entrypoint: 'cli', busy: true })
    await expect(sessions.rereadHistory(id)).rejects.toMatchObject({ code: 'busy' })
    outside.holder = async () => null
    // Seed the next launch independently of the first manager's serialized record cache.
    const file = sessionsFile(dir, () => {})
    const index = (await file.load())!
    index.sessions[0]!.queue = [{ id: 'q', at: 123, content: [{ type: 'text', text: 'Wait' }] }]
    file.save(index)
    await file.flush()
    const restored = buildManager(options).sessions
    await restored.load()
    await expect(restored.rereadHistory(id)).rejects.toMatchObject({ code: 'busy' })
    expect((await restored.open(id)).session).toMatchObject({
      queuePaused: true,
      queue: [{ id: 'q' }],
    })
    expect(read).not.toHaveBeenCalled()
  })

  it('discards a staged replay if the native writer advances during the read', async () => {
    const saved = makeTurnEntries(1, 'First', 'One')
    const gate = deferred<void>()
    const reading = deferred<void>()
    const { id, sessions, threads, outside } = await cached('codex', saved, async (target) => {
      for (const entry of makeTurnEntries(2, 'Second', 'Two')) {
        target.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
      }
      reading.resolve()
      await gate.promise
    })
    const reload = sessions.rereadHistory(id)
    try {
      await Promise.race([reading.promise, reload])
      expect((await sessions.open(id)).entries).toEqual(saved)
      await expect(sessions.rereadHistory(id)).rejects.toMatchObject({ code: 'busy' })
      outside.tail = async () => ({ outside: true, uuid: 'advanced' })
    } finally {
      gate.resolve()
    }
    await expect(reload).rejects.toMatchObject({ code: 'busy' })
    expect(threads.stored.get(id)?.entries.map(({ entry }) => entry)).toEqual(saved)
  })
})

describe('Codex external-continuation rollout sync (#4011)', () => {
  it('replays external Codex rollout appends on open (closed and live) and stays no-op when unchanged', async () => {
    let entries: ThreadEntry[] = makeTurnEntries(1, 'Turn 1 from CLI', 'Reply 1 from CLI')
    const codex = createFakeCodexConnection({ getEntries: () => entries })
    const threads = createMemoryThreadStore()
    const { sessions } = buildManager({ connection: codex.connection, threads: threads.store })
    await sessions.load()

    const imported = await sessions.importSession({
      agentId: 'codex',
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })

    // Initial open loads turn 1 and records the rollout tail baseline.
    const snap1 = await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(1)
    expect(snap1.entries).toHaveLength(2)

    // Unchanged reopen (while live and after closing) must NOT trigger redundant loadSession.
    await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(1)
    await sessions.close(imported.id)
    const cachedSnap = await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(1)
    expect(cachedSnap.entries).toHaveLength(2)

    // External CLI appends turn 2 while session is closed on disk -> next open replays turn 2.
    await writeRolloutTurn(2, 'Turn 2 from external CLI', 'Reply 2 from external CLI')
    entries = [
      ...entries,
      ...makeTurnEntries(2, 'Turn 2 from external CLI', 'Reply 2 from external CLI'),
    ]
    const syncedClosed = await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(2)
    expect(syncedClosed.entries).toHaveLength(4)
    expect(syncedClosed.entries[3]).toMatchObject({
      kind: 'agent',
      markdown: 'Reply 2 from external CLI',
    })

    // External CLI appends turn 3 while session is already live and idle -> next open replays turn 3.
    await writeRolloutTurn(3, 'Turn 3 from external CLI', 'Reply 3 from external CLI')
    entries = [
      ...entries,
      ...makeTurnEntries(3, 'Turn 3 from external CLI', 'Reply 3 from external CLI'),
    ]
    const syncedLive = await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(3)
    expect(syncedLive.entries).toHaveLength(6)
    expect(syncedLive.entries[5]).toMatchObject({
      kind: 'agent',
      markdown: 'Reply 3 from external CLI',
    })

    // Subsequent open with no further rollout writes is a no-op.
    await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(3)
  })

  it('auto-resyncs on window focus return without losing baseline during live close', async () => {
    let entries: ThreadEntry[] = makeTurnEntries(1, 'Turn 1', 'Reply 1')
    const codex = createFakeCodexConnection({ getEntries: () => entries })
    const threads = createMemoryThreadStore()
    const { sessions } = buildManager({ connection: codex.connection, threads: threads.store })
    await sessions.load()

    const imported = await sessions.importSession({
      agentId: 'codex',
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })
    await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(1)

    // Showing the focused session when unchanged triggers no extra replay.
    sessions.show([imported.id], 'win-1', true)
    await vi.waitFor(() => expect(codex.loadCalls).toHaveLength(1))

    // Blur window -> external CLI writes turn 2 -> refocus window -> auto-replays turn 2.
    sessions.show([imported.id], 'win-1', false)
    await writeRolloutTurn(2, 'External after blur', 'External reply after blur')
    entries = [
      ...entries,
      ...makeTurnEntries(2, 'External after blur', 'External reply after blur'),
    ]

    sessions.show([imported.id], 'win-1', true)
    await vi.waitFor(() => expect(codex.loadCalls).toHaveLength(2), { timeout: 10_000 })

    const snap = await sessions.open(imported.id)
    expect(snap.entries).toHaveLength(4)
    expect(snap.entries[3]).toMatchObject({
      kind: 'agent',
      markdown: 'External reply after blur',
    })
    // Refocusing again without further external writes is a no-op.
    sessions.show([imported.id], 'win-1', false)
    sessions.show([imported.id], 'win-1', true)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(codex.loadCalls).toHaveLength(2)
  })

  it('auto-resyncs before sending via prompt, queue, and sendFromTool (both live and closed)', async () => {
    let entries: ThreadEntry[] = makeTurnEntries(1, 'Turn 1', 'Reply 1')
    let turnNum = 1
    const codex = createFakeCodexConnection({
      getEntries: () => entries,
      onPrompt: async (_sessionId, text, target) => {
        turnNum += 1
        const reply = `Kettu reply to ${text}`
        await writeRolloutTurn(turnNum, text, reply)
        entries = [...entries, ...makeTurnEntries(turnNum, text, reply)]
        target?.apply({
          patches: [
            {
              op: 'entry.add',
              entry: {
                kind: 'agent',
                id: target.context().nextId(),
                markdown: reply,
                attachments: [],
                streaming: false,
              },
            },
          ],
          effects: [],
        })
      },
    })
    const threads = createMemoryThreadStore()
    const { sessions } = buildManager({ connection: codex.connection, threads: threads.store })
    await sessions.load()

    const imported = await sessions.importSession({
      agentId: 'codex',
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })
    await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(1)

    // 1. Live session: external CLI appends turn 2 -> user sends via queue() -> resyncs first.
    turnNum += 1
    await writeRolloutTurn(turnNum, 'CLI before queue', 'CLI reply before queue')
    entries = [
      ...entries,
      ...makeTurnEntries(turnNum, 'CLI before queue', 'CLI reply before queue'),
    ]

    await sessions.queue(imported.id, [{ type: 'text', text: 'Kettu queued follow-up' }])
    await vi.waitFor(() => expect(codex.promptTexts).toContain('Kettu queued follow-up'), {
      timeout: 10_000,
    })
    // The text is recorded as the turn starts; its reply is there once the turn has ended.
    const turnEnded = () =>
      vi.waitFor(() => expect(sessions.summary(imported.id).status).toBe('ready'))
    await turnEnded()
    expect(codex.loadCalls).toHaveLength(2)

    const afterQueue = await sessions.open(imported.id)
    const afterQueueTexts = afterQueue.entries.map((entry) =>
      entry.kind === 'agent' ? entry.markdown : entry.kind === 'user' ? entry.content[0] : null,
    )
    expect(afterQueueTexts).toContain('CLI reply before queue')
    expect(afterQueueTexts).toContain('Kettu reply to Kettu queued follow-up')

    // 2. Sending again immediately with no external write does NOT trigger loadSession.
    await sessions.prompt(imported.id, [{ type: 'text', text: 'Kettu unchanged prompt' }])
    await vi.waitFor(() => expect(codex.promptTexts).toContain('Kettu unchanged prompt'), {
      timeout: 10_000,
    })
    await turnEnded()
    expect(codex.loadCalls).toHaveLength(2)

    // 3. Closed session: external CLI appends turn -> sendFromTool() resyncs before sending.
    await sessions.close(imported.id)
    turnNum += 1
    await writeRolloutTurn(turnNum, 'CLI before tool send', 'CLI reply before tool send')
    entries = [
      ...entries,
      ...makeTurnEntries(turnNum, 'CLI before tool send', 'CLI reply before tool send'),
    ]

    await sessions.sendFromTool(
      imported.id,
      'Tool follow-up',
      { sessionId: 'caller-1', title: 'Caller' },
      false,
    )
    await vi.waitFor(() => expect(codex.promptTexts).toContain('Tool follow-up'), {
      timeout: 10_000,
    })
    expect(codex.loadCalls).toHaveLength(3)
    const afterTool = await sessions.open(imported.id)
    expect(
      afterTool.entries.some(
        (entry) => entry.kind === 'agent' && entry.markdown === 'CLI reply before tool send',
      ),
    ).toBe(true)
  })

  it('handles Codex single-writer lock errors gracefully on open, focus, and pre-send without losing sync, and recovers on retry', async () => {
    let entries: ThreadEntry[] = makeTurnEntries(1, 'Turn 1', 'Reply 1')
    let locked = false
    const lockErrorMessage = t('codex.heldElsewhere')
    const codex = createFakeCodexConnection({
      getEntries: () => entries,
      onLoad: async () => {
        if (locked) {
          throw new AgentRequestError('agent_error', lockErrorMessage, -32600)
        }
      },
    })
    const threads = createMemoryThreadStore()
    const { sessions } = buildManager({ connection: codex.connection, threads: threads.store })
    await sessions.load()

    const imported = await sessions.importSession({
      agentId: 'codex',
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })
    await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(1)

    // External CLI writes turn 2 while still holding the writer lock -> open fails cleanly.
    await writeRolloutTurn(2, 'Turn 2 locked', 'Reply 2 locked')
    entries = [...entries, ...makeTurnEntries(2, 'Turn 2 locked', 'Reply 2 locked')]
    locked = true

    const failedOnOpen = await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(2)
    expect(failedOnOpen.session.status).toBe('failed')
    expect(failedOnOpen.session.error?.message).toBe(lockErrorMessage)
    // Prior cached turns stay visible instead of blanking out the thread.
    expect(failedOnOpen.entries).toHaveLength(2)
    expect(failedOnOpen.entries[1]).toMatchObject({ kind: 'agent', markdown: 'Reply 1' })

    // Pre-send while still failed reports the lock error cleanly without sending a prompt.
    await expect(
      sessions.queue(imported.id, [{ type: 'text', text: 'Should wait for retry' }]),
    ).rejects.toMatchObject({
      code: 'busy',
      message: expect.stringContaining(lockErrorMessage),
    })
    expect(codex.promptTexts).toHaveLength(0)

    // Once external CLI exits and lock clears, retry replays turn 1 + turn 2 and restores ready.
    locked = false
    await sessions.retry(imported.id)
    const recovered = await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(3)
    expect(recovered.session.status).toBe('ready')
    expect(recovered.session.error).toBeNull()
    expect(recovered.entries).toHaveLength(4)
    expect(recovered.entries[3]).toMatchObject({ kind: 'agent', markdown: 'Reply 2 locked' })

    // Focus resync hitting a writer lock enters retryable failed state cleanly and recovers on retry.
    sessions.show([imported.id], 'win-1', false)
    await writeRolloutTurn(3, 'Turn 3 focus lock', 'Reply 3 focus lock')
    entries = [...entries, ...makeTurnEntries(3, 'Turn 3 focus lock', 'Reply 3 focus lock')]
    locked = true

    sessions.show([imported.id], 'win-1', true)
    await vi.waitFor(
      async () => expect((await sessions.open(imported.id)).session.status).toBe('failed'),
      { timeout: 10_000 },
    )
    const failedOnFocus = await sessions.open(imported.id)
    expect(failedOnFocus.session.error?.message).toBe(lockErrorMessage)
    expect(failedOnFocus.entries).toHaveLength(4)

    locked = false
    await sessions.retry(imported.id)
    const recoveredFocus = await sessions.open(imported.id)
    expect(recoveredFocus.session.status).toBe('ready')
    expect(recoveredFocus.entries).toHaveLength(6)
    expect(recoveredFocus.entries[5]).toMatchObject({
      kind: 'agent',
      markdown: 'Reply 3 focus lock',
    })

    // Pre-send hitting a writer lock on an idle session fails cleanly without sending a prompt.
    await writeRolloutTurn(4, 'Turn 4 presend lock', 'Reply 4 presend lock')
    entries = [...entries, ...makeTurnEntries(4, 'Turn 4 presend lock', 'Reply 4 presend lock')]
    locked = true

    await expect(
      sessions.prompt(imported.id, [{ type: 'text', text: 'Blocked pre-send' }]),
    ).rejects.toMatchObject({
      code: 'busy',
      message: expect.stringContaining(lockErrorMessage),
    })
    expect(codex.promptTexts).toHaveLength(0)

    locked = false
    await sessions.retry(imported.id)
    const recoveredPreSend = await sessions.open(imported.id)
    expect(recoveredPreSend.session.status).toBe('ready')
    expect(recoveredPreSend.entries).toHaveLength(8)
    expect(recoveredPreSend.entries[7]).toMatchObject({
      kind: 'agent',
      markdown: 'Reply 4 presend lock',
    })
  })

  it('resyncs external writes before resending when retry recovers from a resumeSession lock failure', async () => {
    let entries: ThreadEntry[] = makeTurnEntries(1, 'Turn 1', 'Reply 1')
    let resumeLocked = true
    const lockErrorMessage = t('codex.heldElsewhere')
    const codex = createFakeCodexConnection({
      getEntries: () => entries,
      onResume: async () => {
        if (resumeLocked) {
          throw new AgentRequestError('agent_error', lockErrorMessage, -32600)
        }
      },
    })
    const threads = createMemoryThreadStore()
    const { sessions } = buildManager({ connection: codex.connection, threads: threads.store })
    await sessions.load()

    const imported = await sessions.importSession({
      agentId: 'codex',
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })
    await sessions.open(imported.id)
    await sessions.close(imported.id)

    // External CLI holds lock without having written yet -> prompt fails in failConnect.
    await sessions.prompt(imported.id, [{ type: 'text', text: 'Follow up after lock' }])
    await vi.waitFor(
      async () => expect((await sessions.open(imported.id)).session.status).toBe('failed'),
      { timeout: 10_000 },
    )
    expect(codex.promptTexts).toHaveLength(0)

    // External CLI finishes writing turn 2 and releases the lock before the user clicks Retry.
    await writeRolloutTurn(2, 'Written while locked', 'Reply while locked')
    entries = [...entries, ...makeTurnEntries(2, 'Written while locked', 'Reply while locked')]
    resumeLocked = false

    await sessions.retry(imported.id)
    await vi.waitFor(() => expect(codex.promptTexts).toEqual(['Follow up after lock']), {
      timeout: 10_000,
    })
    const snap = await sessions.open(imported.id)
    expect(
      snap.entries.some(
        (entry) => entry.kind === 'agent' && entry.markdown === 'Reply while locked',
      ),
    ).toBe(true)
    expect(
      snap.entries.some(
        (entry) => entry.kind === 'agent' && entry.markdown === 'Reply to Follow up after lock',
      ),
    ).toBe(true)
  })

  it('backfills baseline without spurious replay for legacy cached Codex sessions unless rollout mtime is newer', async () => {
    let entries: ThreadEntry[] = makeTurnEntries(1, 'Turn 1', 'Reply 1')
    const codex = createFakeCodexConnection({ getEntries: () => entries })
    const threads = createMemoryThreadStore()
    const nowMs = 1_800_000_000_000

    // Seed a legacy cached session record that has no outsideTail yet.
    const { sessions, file } = buildManager({
      connection: codex.connection,
      threads: threads.store,
      now: () => nowMs,
    })
    await sessions.load()
    const imported = await sessions.importSession({
      agentId: 'codex',
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })
    await sessions.open(imported.id)
    await sessions.close(imported.id)
    await sessions.flush()

    // Strip outsideTail from sessions.json to simulate upgrading from a prior version.
    const raw = await file.load()
    expect(raw?.sessions).toHaveLength(1)
    delete raw!.sessions[0]!.outsideTail
    raw!.sessions[0]!.updatedAt = nowMs
    await file.save(raw!)

    // Set rollout mtime older than updatedAt -> reload & open must backfill baseline with 0 replays.
    const older = new Date(nowMs - 60_000)
    await utimes(rolloutFile, older, older)

    const second = buildManager({
      connection: codex.connection,
      threads: threads.store,
      now: () => nowMs,
    })
    await second.sessions.load()
    const loadsBefore = codex.loadCalls.length
    await second.sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(loadsBefore)

    // Now strip outsideTail again and make rollout mtime newer than updatedAt -> must replay.
    await second.sessions.close(imported.id)
    await second.sessions.flush()
    const raw2 = await file.load()
    delete raw2!.sessions[0]!.outsideTail
    raw2!.sessions[0]!.updatedAt = nowMs - 60_000
    await file.save(raw2!)
    await writeRolloutTurn(2, 'Newer rollout turn', 'Newer rollout reply')
    entries = [...entries, ...makeTurnEntries(2, 'Newer rollout turn', 'Newer rollout reply')]
    const newer = new Date(nowMs + 60_000)
    await utimes(rolloutFile, newer, newer)

    const third = buildManager({
      connection: codex.connection,
      threads: threads.store,
      now: () => nowMs,
    })
    await third.sessions.load()
    const snap = await third.sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(loadsBefore + 1)
    expect(snap.entries).toHaveLength(4)
    expect(snap.entries[3]).toMatchObject({ kind: 'agent', markdown: 'Newer rollout reply' })
  })

  it('does not interrupt an actively running Codex turn on refocus or open', async () => {
    const entries: ThreadEntry[] = makeTurnEntries(1, 'Turn 1', 'Reply 1')
    const turnGate = deferred<void>()
    const turnStarted = deferred<void>()
    const codex = createFakeCodexConnection({
      getEntries: () => entries,
      onPrompt: async (_sessionId, text, target) => {
        turnStarted.resolve()
        await turnGate.promise
        target?.apply({
          patches: [
            {
              op: 'entry.add',
              entry: {
                kind: 'agent',
                id: target.context().nextId(),
                markdown: `Finished ${text}`,
                attachments: [],
                streaming: false,
              },
            },
          ],
          effects: [],
        })
      },
    })
    const threads = createMemoryThreadStore()
    const { sessions } = buildManager({ connection: codex.connection, threads: threads.store })
    await sessions.load()

    const imported = await sessions.importSession({
      agentId: 'codex',
      projectPath: repo,
      acpSessionId: THREAD_ID,
    })
    await sessions.open(imported.id)
    expect(codex.loadCalls).toHaveLength(1)

    await sessions.prompt(imported.id, [{ type: 'text', text: 'Long running turn' }])
    await turnStarted.promise
    await expect(sessions.rereadHistory(imported.id)).rejects.toMatchObject({ code: 'busy' })

    // Even if rollout bytes appear mid-turn (written by Codex itself), focus/open must NOT reload.
    await writeRolloutTurn(2, 'Mid-turn flush', 'Partial flush')
    sessions.show([imported.id], 'win-1', false)
    sessions.show([imported.id], 'win-1', true)
    const duringTurn = await sessions.open(imported.id)
    expect(duringTurn.session.status).toBe('running')
    expect(codex.loadCalls).toHaveLength(1)

    turnGate.resolve()
    await vi.waitFor(
      async () => expect((await sessions.open(imported.id)).session.status).toBe('ready'),
      { timeout: 10_000 },
    )
    expect(codex.loadCalls).toHaveLength(1)
  })
})
