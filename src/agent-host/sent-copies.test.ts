import { mkdir, readdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Attachment, ThreadEntry, UserContent } from '@shared/thread'
import type { AgentRuntime } from './agent-manager/deps'
import type { AgentManager } from './agents'
import { Attachments, sendAttachment } from './attachments'
import { AgentRequestError, type AgentConnection, type SessionTarget } from './connection'
import { Diagnostics } from './diagnostics'
import type { Projects } from './projects'
import type { ScratchFolders } from './scratch'
import { SessionManager } from './sessions'
import type { SessionEvents } from './sessions/deps'
import { sessionSentRefs, type LiveMessages } from './sessions/sent-refs'
import { corruptName, JsonFile, returnedFile, sessionsFile, type SessionRecord } from './storage'
import { tempFolder } from './testing/temp'
import { inThreadWorker } from './testing/thread-worker'
import { ThreadStore } from './threads/store'

const DAY_MS = 24 * 60 * 60 * 1000
const log = (): void => {}
const cleanups: (() => Promise<unknown> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const record = (id: string, more: Partial<SessionRecord> = {}): SessionRecord => ({
  id,
  agentId: 'codex',
  acpSessionId: `acp-${id}`,
  projectPath: '/repo',
  title: id,
  createdAt: 1,
  updatedAt: 1,
  lastViewedAt: 1,
  parentId: null,
  origin: 'user',
  description: null,
  branch: null,
  hasMessages: true,
  ...more,
})

const nameOf = (digit: string): string => `${digit.repeat(64)}.pdf`

const draftOf = (id: string): Attachment => ({
  id,
  type: 'file',
  name: 'spec.pdf',
  uri: null,
  mimeType: 'application/pdf',
  size: 4,
  sent: null,
  thumb: null,
  blob: null,
})

/** A message with the file named by `digit`. */
const sent = (digit: string): UserContent[] => {
  const file = path.join(tmpdir(), 'data', 'attachments', 'sent', nameOf(digit))
  const attachment = { ...draftOf('a1'), uri: pathToFileURL(file).href, sent: 'linked' as const }
  return [{ type: 'ref', ref: { kind: 'attachment', attachment } }]
}

const user = (content: UserContent[], id = 'u1'): ThreadEntry => ({ kind: 'user', id, content })

interface Folder {
  records?: SessionRecord[]
  threads?: Record<string, ThreadEntry[]>
  setAside?: Record<string, ThreadEntry[]>
  /** The files of state/ by name, as they are on the disk; null for none. */
  state?: Record<string, string | null>
  before?: (threads: ThreadStore, root: string) => Promise<unknown>
  /** Where the agents are not as those of `running`. */
  agents?: Partial<Record<keyof AgentManager, unknown>>
}

/** Agents that run and, unless told otherwise, delete their own record of a session with it. */
const running = (can = true, deleteSession = async (): Promise<void> => {}) => ({
  ensureReady: async () => ({
    init: { capabilities: { deleteSession: can } },
    connection: { deleteSession },
  }),
})

const refuse = (code: number | null) => async (): Promise<never> => {
  throw new AgentRequestError('agent_error', 'Not deleted', code)
}

/** A data folder as a start finds it, with the copies `a` and `b` sent 31 days ago. */
async function start(folder: Folder = {}) {
  const root = await tempFolder('yuyu-sent-copies-')
  const stateDir = path.join(root, 'state')
  await mkdir(stateDir, { recursive: true })
  const threads = new ThreadStore({
    file: path.join(stateDir, 'threads.db'),
    createWorker: (data) => inThreadWorker(data),
    log,
  })
  cleanups.push(() => threads.close())
  await threads.ready
  const recordsById = new Map((folder.records ?? []).map((item) => [item.id, item]))
  for (const [id, entries] of Object.entries(folder.threads ?? {})) {
    const rec = recordsById.get(id)
    await threads.write(id, {
      head: { agentId: rec?.agentId ?? 'codex', acpSessionId: rec?.acpSessionId ?? `acp-${id}` },
      entries: entries.map((entry, pos) => ({ pos, entry })),
      setAside: (folder.setAside?.[id] ?? []).map((entry, i) => ({ pos: 100 + i, entry })),
    })
  }
  const files = {
    'sessions.json': JSON.stringify({ version: 1, sessions: folder.records ?? [] }),
    'sent-kept.json': JSON.stringify({ version: 1, hashes: [] }),
    ...folder.state,
  }
  for (const [name, text] of Object.entries(files)) {
    if (text !== null) await writeFile(path.join(stateDir, name), text)
  }
  await folder.before?.(threads, root)
  const sentDir = path.join(root, 'attachments', 'sent')
  /** A copy last sent `days` ago. */
  const copy = async (digit: string, days: number): Promise<void> => {
    await mkdir(sentDir, { recursive: true })
    const file = path.join(sentDir, nameOf(digit))
    await writeFile(file, 'data')
    const at = new Date(Date.now() - days * DAY_MS)
    await utimes(file, at, at)
  }
  await copy('a', 31)
  await copy('b', 31)
  return { root, stateDir, threads, copy, ...(await load(root, threads, folder.agents)) }
}

/** Reads the data folder as a start does. */
async function load(root: string, threads: ThreadStore, agents: Folder['agents'] = {}) {
  const attachments = new Attachments({ userDataPath: root, log })
  await attachments.load()
  const sessions = new SessionManager({
    platform: process.platform,
    agents: {
      has: () => true,
      ...running(),
      sessionsChanged: () => {},
      name: () => 'Codex',
      status: () => ({ capabilities: {}, limits: [] }),
      ...agents,
    } as unknown as AgentManager,
    projects: { list: () => [], find: () => undefined } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(root, log),
    returned: returnedFile(root, log),
    portOpen: () => false,
    threads,
    attachments,
    reportsDir: path.join(root, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {} }) as never,
    timings: { checkpointMs: 10 },
  })
  cleanups.push(async () => {
    sessions.shutdown()
    await sessions.flush()
  })
  await sessions.load()
  return {
    attachments,
    sessions,
    /** The first digits of the copies there are. */
    copies: async (): Promise<string[]> =>
      (await readdir(path.join(root, 'attachments', 'sent'))).map((name) => name[0]!).sort(),
  }
}

const message = { id: 'q1', at: 1, content: sent('a') }
const holders: [string, Folder][] = [
  ['a session', { records: [record('s1')], threads: { s1: [user(sent('a'))] } }],
  [
    'an archived session',
    { records: [record('s1', { archivedAt: 5 })], threads: { s1: [user(sent('a'))] } },
  ],
  [
    'a Bot chat',
    {
      records: [record('s1', { origin: 'bot_main', bot: { botId: 'bot-1', role: 'main' } })],
      threads: { s1: [user(sent('a'))] },
    },
  ],
  [
    'the work of a Bot that moved to another computer',
    {
      records: [
        record('s1', {
          origin: 'bot_work',
          bot: { botId: 'bot-1', role: 'work', homeHostId: 'devbox' },
        }),
      ],
      threads: { s1: [user(sent('a'))] },
    },
  ],
  ['a stored thread the list lacks', { threads: { s1: [user(sent('a'))] } }],
  [
    'a message from another session, by its path on Windows,',
    {
      records: [record('s1')],
      threads: {
        s1: [
          {
            kind: 'session_message',
            id: 'm1',
            senderId: 's0',
            content: [{ type: 'text', text: `Read C:\\Y\\attachments\\sent\\${nameOf('a')} now` }],
          },
        ],
      },
    },
  ],
  [
    'a request to a Bot',
    {
      records: [record('s1')],
      threads: {
        s1: [
          {
            kind: 'bot_handoff',
            id: 'h1',
            botId: 'bot-1',
            botName: 'Dev',
            botHandle: 'dev',
            botSessionId: null,
            prompt: `Read /data/attachments/sent/${nameOf('a')}`,
            status: 'sent',
            summary: null,
          } as ThreadEntry,
        ],
      },
    },
  ],
  [
    'the conversation another agent took over',
    {
      records: [record('s1')],
      threads: {
        s1: [
          {
            kind: 'takeover',
            id: 't1',
            agentId: 'codex',
            turns: 1,
            omitted: 0,
            carried: `User: see file:///data/attachments/sent/${nameOf('a')}`,
            after: null,
          },
        ],
      },
    },
  ],
  [
    'a message an edit put aside',
    {
      records: [record('s1')],
      threads: { s1: [user([{ type: 'text', text: 'Hi' }])] },
      setAside: { s1: [user(sent('a'), 'u2')] },
    },
  ],
  [
    'a queued message',
    { records: [record('s1', { queue: [message] })], threads: { s1: [user([])] } },
  ],
  [
    'a message another session waits to deliver',
    { records: [record('s1', { pendingInterSession: [message] })], threads: { s1: [user([])] } },
  ],
  [
    'a message given back to the composer',
    {
      state: {
        'returned.json': JSON.stringify({
          version: 1,
          messages: [{ sessionId: null, content: sent('a'), at: 1 }],
        }),
      },
    },
  ],
  [
    'a draft',
    {
      state: {
        'attachments.json': JSON.stringify({
          version: 1,
          attachments: [
            {
              id: 'd1',
              type: 'file',
              name: 'spec.pdf',
              mimeType: 'application/pdf',
              size: 4,
              path: `/data/attachments/sent/${nameOf('a')}`,
              thumb: null,
              addedAt: 1,
            },
          ],
        }),
      },
    },
  ],
  [
    'a draft in a list from a newer app',
    {
      state: {
        'attachments.json': JSON.stringify({
          version: 999,
          drafts: [{ file: `/data/attachments/sent/${nameOf('a')}` }],
        }),
      },
    },
  ],
  [
    'a workflow task',
    {
      before: (threads) =>
        threads.task('put', {
          task: {
            id: 't1',
            projectPath: '/repo',
            status: 'running',
            updatedAt: 1,
            input: `/data/attachments/sent/${nameOf('a')}`,
          } as never,
        }),
    },
  ],
  [
    'a job of a Bot that has no session yet',
    {
      state: {
        'bots-requests.json': JSON.stringify({
          version: 1,
          requests: [{ id: 'r1', prompt: `Read /data/attachments/sent/${nameOf('a')}` }],
        }),
      },
    },
  ],
]

describe('the sweep at a start', () => {
  it.each(holders)('keeps an old file %s names, and only that one', async (_name, folder) => {
    const host = await start(folder)
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual(['a'])
  })

  it('keeps a file nothing names until 30 days after it was last sent', async () => {
    const host = await start()
    await host.copy('b', 29)
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual(['b'])
  })

  it('counts a draft that is not saved yet, as of a sent message that is edited', async () => {
    const host = await start()
    const file = path.join(host.attachments.sentFolder, nameOf('a'))
    await host.attachments.addPath(file, 'file', null)
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual(['a'])
    await host.attachments.flush()
  })

  it('counts a thread in memory, as of a fork that is not stored yet', () => {
    const live = {
      record: record('f1', { queue: [message] }),
      thread: { order: ['u1'], byId: { u1: user(sent('b')) }, session: {} },
      setAside: [{ pos: 1, entry: user(sent('c'), 'u2') }],
      replaying: false,
      partial: false,
      emptyReplay: false,
      windowFrom: 0,
      pendingInterSession: [],
      first: { content: sent('d') },
      heldFirst: null,
      turn: null,
      failure: null,
    } as unknown as LiveMessages
    const refs = (more: Partial<LiveMessages> = {}) =>
      sessionSentRefs({
        status: 'ok',
        records: new Map([['f1', live.record]]),
        live: new Map([['f1', { ...live, ...more }]]),
        kept: [],
      })
    expect([...refs().hashes].map((hash) => hash[0]).sort()).toEqual(['a', 'b', 'c', 'd'])
    expect([...refs().stored]).toEqual([])
    // What only the store holds has to be found there.
    expect([...refs({ windowFrom: 40 }).stored]).toEqual(['f1'])
    expect([...refs({ replaying: true }).stored]).toEqual(['f1'])
  })

  it('passes over sessions that never sent anything from here', async () => {
    const host = await start({
      records: [
        record('imported', { imported: true, hasMessages: undefined }),
        record('unsent', { acpSessionId: '', hasMessages: undefined }),
      ],
    })
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual([])
  })

  const damaged = '{"version":1,"sess'
  const newer = '{"version":999}'
  const oneBad = JSON.stringify({ version: 1, sessions: [record('s1'), { id: 's2' }] })
  it.each<[string, Folder]>([
    ['the session list is damaged', { state: { 'sessions.json': damaged } }],
    ['one session in the list is damaged', { state: { 'sessions.json': oneBad } }],
    ['the session list is from a newer app', { state: { 'sessions.json': newer } }],
    ['the session list is missing', { state: { 'sessions.json': null } }],
    ['the returned messages are damaged', { state: { 'returned.json': damaged } }],
    ['the returned messages are from a newer app', { state: { 'returned.json': newer } }],
    [
      'the session list was damaged at an earlier start',
      { state: { [path.basename(corruptName('sessions.json', 1))]: oneBad } },
    ],
    [
      'the drafts were damaged at an earlier start',
      { state: { [path.basename(corruptName('attachments.json', 1))]: damaged } },
    ],
    [
      'the threads were damaged at an earlier start',
      { state: { 'threads.db.corrupt-2026-01-01T00-00-00-000Z': '' } },
    ],
    ['the thread of a session is gone', { records: [record('s1')] }],
    [
      'the thread of a session an older version listed is gone',
      { records: [record('s1', { hasMessages: undefined })] },
    ],
    [
      'another list cannot be read',
      { before: (_threads, root) => symlink('gone', path.join(root, 'state', 'routines.json')) },
    ],
  ])('removes nothing when %s', async (_name, folder) => {
    const host = await start(folder)
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual(['a', 'b'])
  })

  it('tells which drafts wait in messages not sent yet, unless a list was not read', async () => {
    const waiting = (id: string): UserContent[] => [
      { type: 'ref', ref: { kind: 'attachment', attachment: { ...draftOf(id) } } },
    ]
    const state = {
      'returned.json': JSON.stringify({
        version: 1,
        messages: [{ sessionId: null, content: waiting('returned'), at: 1 }],
      }),
    }
    const host = await start({
      records: [
        record('s1', {
          archivedAt: 5,
          queue: [{ id: 'q1', at: 1, content: waiting('queued') }],
          pendingInterSession: [{ id: 'q2', at: 1, content: waiting('pending') }],
          rewound: {
            entryId: 'u1',
            turns: 1,
            draft: waiting('put by'),
            used: null,
            point: { ref: null, text: 'Hi', occurrence: 1 },
          },
        }),
      ],
      state,
    })
    expect([...host.sessions.waitingAttachments()!].sort()).toEqual([
      'pending',
      'put by',
      'queued',
      'returned',
    ])
    for (const [name, text] of [
      ['sessions.json', oneBad],
      ['sessions.json', newer],
      ['sessions.json', null],
      ['returned.json', damaged],
    ] as const) {
      const unread = await start({ state: { ...state, [name]: text } })
      expect(unread.sessions.waitingAttachments()).toBeNull()
    }
  })

  it('removes nothing at the start after the one that found a damaged session', async () => {
    const host = await start({ state: { 'sessions.json': oneBad } })
    await writeFile(path.join(host.stateDir, 'sessions.json'), '{"version":1,"sessions":[]}')
    const next = await load(host.root, host.threads)
    await next.attachments.sent.sweep()
    expect(await next.copies()).toEqual(['a', 'b'])
  })

  it('removes nothing when the threads cannot be read, or before the sessions are', async () => {
    const host = await start()
    await host.threads.close()
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual(['a', 'b'])

    const early = new Attachments({ userDataPath: host.root, log })
    await early.load()
    await early.sent.sweep()
    expect(await host.copies()).toEqual(['a', 'b'])
  })
})

describe('deleting sessions', () => {
  /** Waits for what a deletion set off; the store answers its removal before a later read. */
  const settled = async (host: Awaited<ReturnType<typeof start>>): Promise<void> => {
    await host.threads.sentRefs(null)
    await host.attachments.sent.sessionsRemoved([], [])
  }

  it('removes a file with the last session that sent it, whatever its age', async () => {
    const host = await start({
      records: [record('s1'), record('s2', { archivedAt: 5 })],
      threads: { s1: [user([...sent('a'), ...sent('b')])], s2: [user(sent('b'))] },
    })
    await host.copy('a', 1)
    await host.copy('b', 1)
    await host.copy('c', 40)
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['b', 'c'])
    await host.sessions.delete('s2')
    await settled(host)
    expect(await host.copies()).toEqual(['c'])
  })

  it('keeps a file a Bot has yet to be given', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user([...sent('a'), ...sent('b')])] },
      state: {
        'bots-requests.json': JSON.stringify({ prompt: `attachments/sent/${nameOf('a')}` }),
      },
    })
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['a'])
  })

  it('removes the file of a session its agent does not have any more', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
      agents: running(true, refuse(-32002)),
    })
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['b'])
  })

  const source = { sourceHarness: 'codex', sourceSessionId: 'acp-s0' } as const
  it.each<[string, Folder['agents'], Partial<SessionRecord>?]>([
    ['its agent is not there', { has: () => false }],
    ['its agent is turned off', { isDisabled: () => true }],
    ['its agent does not start', { ensureReady: refuse(null) }],
    ['its agent cannot delete sessions', running(false)],
    ['its agent refuses to delete it', running(true, refuse(null)), { agentId: 'claude-code' }],
    [
      'an agent that had it before is not there',
      { has: (id: string) => id === 'codex' },
      { earlier: [{ agentId: 'claude-code', acpSessionId: 'acp-s0', endedAt: 't1' }] },
    ],
    [
      'an import copied it from another agent',
      {},
      {
        earlier: [{ agentId: 'claude-code', acpSessionId: '', endedAt: 't1' }],
        importInfo: { tier: 'replica', ...source },
      },
    ],
    ['an import forked it', {}, { importInfo: { tier: 'native', ...source, forked: true } }],
  ])('leaves the file of a session to a later start when %s', async (_name, agents, more) => {
    const host = await start({
      records: [record('s1', more)],
      threads: { s1: [user(sent('a'))] },
      agents,
    })
    await host.copy('a', 1)
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['a', 'b'])
  })

  it('leaves the files of a Bot chat, which goes too when the Bot moves, to a later start', async () => {
    const host = await start({
      records: [record('s1', { origin: 'bot_main', bot: { botId: 'bot-1', role: 'main' } })],
      threads: { s1: [user(sent('a'))] },
    })
    await host.copy('a', 1)
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['a', 'b'])
    await host.copy('a', 31)
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual([])
  })

  it.each<[string, Folder]>([
    ['the session list is damaged', { state: { 'sessions.json': '{' } }],
    ['the session list is from a newer app', { state: { 'sessions.json': '{"version":999}' } }],
    ['the thread of another session is gone', { records: [record('s2')] }],
  ])('removes nothing when %s', async (_name, folder) => {
    const host = await start(folder)
    await host.attachments.sent.sessionsRemoved(['s1'], ['a'.repeat(64)])
    expect(await host.copies()).toEqual(['a', 'b'])
  })

  it('keeps a file another session has sent before its message is stored', async () => {
    const host = await start({ records: [record('s1')], threads: { s1: [] } })
    const send = async (sessionId: string): Promise<string> => {
      const bytes = new TextEncoder().encode('%PDF').buffer as ArrayBuffer
      const source = { bytes, mimeType: 'application/pdf', name: 'spec.pdf' }
      const { id } = await host.attachments.add(source, null)
      const draft = host.attachments.get(id)
      const { changes } = await sendAttachment(host.attachments, draft, null, { sessionId })
      return fileURLToPath(changes.uri!)
    }
    const file = await send('s1')
    expect(await send('s2')).toBe(file)
    await host.attachments.sent.sessionsRemoved(['s1'], [])
    expect((await stat(file)).isFile()).toBe(true)
    await host.attachments.sent.sessionsRemoved(['s2'], [])
    await expect(stat(file)).rejects.toThrow()
  })

  it('keeps a shared file across a restart after removing one session and deleting the other', async () => {
    const host = await start({
      records: [record('s1', { projectPath: '/repo' }), record('s2', { projectPath: '/other' })],
      threads: {
        s1: [user(sent('a'))],
        s2: [user([...sent('a'), ...sent('b')])],
      },
    })
    await host.copy('a', 1)
    await host.copy('b', 1)
    await host.sessions.removeProject('/repo')
    await host.attachments.flush()
    await host.sessions.flush()

    const next = await load(host.root, host.threads)
    await next.sessions.delete('s2')
    await settled({ ...host, ...next })
    // `b` belonged only to `s2` and goes at once; `a` waits since `s1` can still be imported.
    expect(await next.copies()).toEqual(['a'])

    // Once `a` ages out in a sweep, its kept entry is pruned so sending it again deletes cleanly.
    await host.copy('a', 31)
    await next.attachments.sent.sweep()
    expect(await next.copies()).toEqual([])

    await host.copy('a', 1)
    await next.attachments.sent.sessionsRemoved(['s3'], ['a'.repeat(64)])
    expect(await next.copies()).toEqual([])
  })

  it('keeps a shared file across a restart when the first session could not be deleted upstream', async () => {
    const host = await start({
      records: [record('s1', { agentId: 'claude-code' }), record('s2', { agentId: 'codex' })],
      threads: {
        s1: [user(sent('a'))],
        s2: [user(sent('a'))],
      },
      agents: {
        ensureReady: async (agentId: string) => ({
          init: { capabilities: { deleteSession: agentId === 'codex' } },
          connection: { deleteSession: async () => {} },
        }),
      },
    })
    await host.copy('a', 1)
    await host.sessions.delete('s1')
    await host.attachments.flush()
    await host.sessions.flush()

    const next = await load(host.root, host.threads)
    await next.sessions.delete('s2')
    await settled({ ...host, ...next })
    expect(await next.copies()).toEqual(['a', 'b'])
  })

  it.each<[string, Folder]>([
    ['sent-kept.json is damaged', { state: { 'sent-kept.json': '{' } }],
    [
      'sent-kept.json holds an invalid hash',
      { state: { 'sent-kept.json': JSON.stringify({ version: 1, hashes: ['not-a-hash'] }) } },
    ],
    [
      'sent-kept.json is from a newer app',
      { state: { 'sent-kept.json': '{"version":999,"hashes":[]}' } },
    ],
    [
      'sent-kept.json was moved aside at an earlier start',
      { state: { [path.basename(corruptName('sent-kept.json', 1))]: '{' } },
    ],
  ])('leaves immediate deletions to a later start when %s', async (_name, folder) => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
      ...folder,
    })
    await host.copy('a', 1)
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['a', 'b'])

    // A later sweep still removes aged unreferenced copies.
    await host.copy('a', 31)
    await host.attachments.sent.sweep()
    expect(await host.copies()).toEqual([])
  })

  it('leaves immediate deletions to a later start when threads.db was moved aside', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
      state: { 'threads.db.corrupt-2026-01-01T00-00-00-000Z': '' },
    })
    await host.copy('a', 1)
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['a', 'b'])
  })

  it('keeps existing files on first start without sent-kept.json, then removes new ones after restart', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
      state: { 'sent-kept.json': null },
    })
    await host.copy('a', 1)
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['a', 'b'])

    await host.threads.write('s2', {
      head: { agentId: 'codex', acpSessionId: 'acp-s2' },
      entries: [{ pos: 0, entry: user(sent('c')) }],
    })
    await writeFile(
      path.join(host.stateDir, 'sessions.json'),
      JSON.stringify({ version: 1, sessions: [record('s2')] }),
    )
    await host.copy('c', 1)

    const next = await load(host.root, host.threads)
    await next.sessions.delete('s2')
    await settled({ ...host, ...next })
    expect(await next.copies()).toEqual(['a', 'b'])

    // An empty sent folder on first start still writes an empty sent-kept.json so the next start
    // treats newly sent files as tracked rather than pre-upgrade leftovers.
    const emptyRoot = await tempFolder('yuyu-sent-empty-init-')
    await mkdir(path.join(emptyRoot, 'state'), { recursive: true })
    const initial = new Attachments({ userDataPath: emptyRoot, log })
    await initial.load()
    expect((await stat(path.join(emptyRoot, 'state', 'sent-kept.json'))).isFile()).toBe(true)
  })

  it('persists existing files across restarts after keepAllUntilSweep while new files still delete', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
    })
    await host.copy('a', 1)
    host.attachments.sent.keepAllUntilSweep()
    await host.attachments.flush()

    const next = await load(host.root, host.threads)
    await next.sessions.delete('s1')
    await settled({ ...host, ...next })
    expect(await next.copies()).toEqual(['a', 'b'])

    await host.copy('c', 1)
    await next.attachments.sent.sessionsRemoved(['s2'], ['c'.repeat(64)])
    expect(await next.copies()).toEqual(['a', 'b'])
  })

  it('persists existing files across a restart when a tracked keep lookup fails', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
    })
    await host.copy('a', 1)
    host.attachments.sent.trackKeep(Promise.reject(new Error('db unavailable')))
    await host.attachments.flush()

    const next = await load(host.root, host.threads)
    await next.sessions.delete('s1')
    await settled({ ...host, ...next })
    expect(await next.copies()).toEqual(['a', 'b'])
  })

  it('does not fail startup and keeps files when sent-kept.json cannot be read', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
      state: { 'sent-kept.json': null },
      before: async (_threads, root) => {
        await mkdir(path.join(root, 'state', 'sent-kept.json'))
      },
    })
    await host.copy('a', 1)
    await host.sessions.delete('s1')
    await settled(host)
    expect(await host.copies()).toEqual(['a', 'b'])
  })

  it('preserves earlier kept hashes when sent-kept.json fails with EACCES on load and later becomes writable', async () => {
    const host = await start({
      records: [record('s1')],
      threads: { s1: [user(sent('a'))] },
      state: {
        'sent-kept.json': JSON.stringify({ version: 1, hashes: ['a'.repeat(64)] }),
      },
    })
    await host.copy('a', 1)

    const origLoad = JsonFile.prototype.load
    let injected = false
    const spy = vi.spyOn(JsonFile.prototype, 'load').mockImplementation(function (
      this: JsonFile<unknown>,
    ) {
      if (!injected && path.basename(this.file) === 'sent-kept.json') {
        injected = true
        return Promise.reject(
          Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
        )
      }
      return origLoad.call(this)
    })
    let during: Awaited<ReturnType<typeof load>>
    try {
      during = await load(host.root, host.threads)
    } finally {
      spy.mockRestore()
    }
    expect(injected).toBe(true)

    // Once the file is writable again, recording a new hash must not wipe the earlier one.
    during.attachments.sent.keepHashes(['c'.repeat(64)])
    await during.attachments.flush()

    const after = await load(host.root, host.threads)
    await after.sessions.delete('s1')
    await settled({ ...host, ...after })
    expect(await after.copies()).toEqual(['a', 'b'])
  })

  it('does not overwrite sent-kept.json when both the list and sent folder are unreadable on load', async () => {
    const root = await tempFolder('yuyu-sent-unreadable-both-')
    const stateDir = path.join(root, 'state')
    await mkdir(stateDir, { recursive: true })
    await mkdir(path.join(root, 'attachments'), { recursive: true })
    const original = JSON.stringify({ version: 1, hashes: ['a'.repeat(64)] })
    const keptPath = path.join(stateDir, 'sent-kept.json')
    await writeFile(keptPath, original)
    // A regular file at attachments/sent makes readdir fail with ENOTDIR even under root.
    await writeFile(path.join(root, 'attachments', 'sent'), 'blocked')

    const origLoad = JsonFile.prototype.load
    let injected = false
    const spy = vi.spyOn(JsonFile.prototype, 'load').mockImplementation(function (
      this: JsonFile<unknown>,
    ) {
      if (!injected && path.basename(this.file) === 'sent-kept.json') {
        injected = true
        return Promise.reject(
          Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
        )
      }
      return origLoad.call(this)
    })
    const attachments = new Attachments({ userDataPath: root, log })
    try {
      await attachments.load()
    } finally {
      spy.mockRestore()
    }
    expect(injected).toBe(true)

    attachments.sent.keepHashes(['c'.repeat(64)])
    await attachments.flush()
    expect(await readFile(keptPath, 'utf8')).toBe(original)
  })

  it('keeps a kept file during sweep while an imported session is unopened, while sweeping unkept files', async () => {
    const host = await start({
      records: [record('s1', { projectPath: '/repo' })],
      threads: { s1: [user(sent('a'))] },
    })
    await host.sessions.removeProject('/repo')
    await host.attachments.flush()
    await host.sessions.flush()

    // Re-imported without being opened yet (no stored thread) alongside an unkept 31-day-old copy.
    await writeFile(
      path.join(host.stateDir, 'sessions.json'),
      JSON.stringify({
        version: 1,
        sessions: [record('s1-re', { imported: true, hasMessages: undefined })],
      }),
    )
    const next = await load(host.root, host.threads)
    await next.attachments.sent.sweep()
    expect(await next.copies()).toEqual(['a'])
  })

  it('keeps a branch attachment across Pi branch switch when another session sharing it is deleted', async () => {
    const targets = new Map<string, SessionTarget>()
    const branchEntries = (branchId: string): ThreadEntry[] =>
      branchId === 'branch-a'
        ? [user(sent('a'), 'u-a')]
        : [user([{ type: 'text', text: 'Branch B' }], 'u-b')]
    const connection = {
      isClosed: false,
      register: (acpId: string, target: SessionTarget) => {
        targets.set(acpId, target)
      },
      unregister: (acpId: string) => {
        targets.delete(acpId)
      },
      deleteSession: async () => {},
      closeSession: async () => {},
      switchBranch: async (
        acpId: string,
        _cwd: string,
        branchId: string,
        _attach?: unknown,
        beforeReplay?: () => void,
      ) => {
        beforeReplay?.()
        targets.get(acpId)?.apply({
          patches: branchEntries(branchId).map((entry) => ({ op: 'entry.add' as const, entry })),
          effects: [],
        })
        return {
          setup: { config: [] },
          branches: { activeLeafId: branchId, branchCount: 2, hasBranches: true, nodes: [] },
        }
      },
    } as unknown as AgentConnection
    const piRuntime = {
      agentId: 'pi' as const,
      init: { capabilities: { branches: true, deleteSession: true } },
      connection,
    } as unknown as AgentRuntime
    const codexRuntime = {
      agentId: 'codex' as const,
      init: { capabilities: { deleteSession: true } },
      connection: { isClosed: false, deleteSession: async () => {} },
    } as unknown as AgentRuntime

    const host = await start({
      records: [record('s1', { agentId: 'pi' }), record('s2', { agentId: 'codex' })],
      threads: {
        s1: [user(sent('a'), 'u-a')],
        s2: [user(sent('a'), 'u-2')],
      },
      agents: {
        assertEnabled: () => {},
        isDisabled: () => false,
        signedIn: () => {},
        authRequired: () => {},
        hasContext: () => false,
        restoreConfig: (_id: string, config: unknown) => config,
        status: (id: string) => ({
          capabilities:
            id === 'pi' ? { branches: true, deleteSession: true } : { deleteSession: true },
          limits: [],
        }),
        runtime: (id: string) => (id === 'pi' ? piRuntime : codexRuntime),
        ensureReady: async (id: string) => (id === 'pi' ? piRuntime : codexRuntime),
      },
    })
    await host.copy('a', 1)

    await host.sessions.switchBranch('s1', 'branch-b')
    await vi.waitFor(async () => expect(await host.threads.sentRefsOf(['s1'])).toEqual([]))

    await host.sessions.delete('s2')
    await settled(host)
    expect(await host.copies()).toEqual(['a', 'b'])

    await host.sessions.switchBranch('s1', 'branch-a')
    expect((await stat(path.join(host.root, 'attachments', 'sent', nameOf('a')))).isFile()).toBe(
      true,
    )
  })
})
