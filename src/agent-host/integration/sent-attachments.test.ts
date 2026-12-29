// A file sent in a conversation stays for as long as a session that names it does, however old it
// is: across restarts, in the archive and out of it again, in a Bot's chat and in its work. It goes
// with the last of those sessions, and with none while the list of them cannot be read or an agent
// still has the conversation, to be imported again.

import { expectedMoveChecks } from '../bots/storage'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import type { ThreadEntry, UserContent } from '@shared/thread'
import { SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { ClaudeConnection } from '../claude/connection'
import type { TranscriptRecord } from '../claude/rewind'
import type { StoredMessage } from '../claude/sdk'
import type { HostedDriver } from '../driver'
import { FakeChild, FakeClaudeSdk } from '../testing/fake-claude-sdk'
import { startTestHost, type TestHost, type TestHostOptions } from '../testing/harness'
import { tempFolder } from '../testing/temp'
import { schemaAt } from '../threads/db'

vi.setConfig({ testTimeout: 60_000 })

const DAY_MS = 24 * 60 * 60 * 1000
const hosts: TestHost[] = []
let dir: string

beforeEach(async () => {
  dir = await tempFolder('yuyu-sent-files-')
})

afterEach(async () => {
  vi.useRealTimers()
  for (const host of hosts.splice(0)) await host.stop()
})

/** The files the messages of a session link to. */
const linked = (entries: ThreadEntry[]): string[] =>
  entries.flatMap((entry) =>
    entry.kind === 'user'
      ? entry.content.flatMap((item) =>
          item.type === 'ref' && item.ref.kind === 'attachment' && item.ref.attachment.uri
            ? [fileURLToPath(item.ref.attachment.uri)]
            : [],
        )
      : [],
  )

async function start(options: TestHostOptions = {}) {
  const host = await startTestHost({
    userDataPath: dir,
    sessionTimings: { checkpointMs: 10 },
    ...options,
  })
  hosts.push(host)
  const window = host.connect()

  const create = async (
    projectPath: string | null = null,
    agentId: 'fake-agent' | 'claude-code' = 'fake-agent',
  ): Promise<string> => (await window.request('sessions.create', { agentId, projectPath })).id

  /** A message with a file handed over as bytes, as one dropped on the page or sent by a phone. */
  const withFile = async (name: string): Promise<UserContent[]> => {
    const attachment = await window.request('attachments.add', {
      source: {
        bytes: new TextEncoder().encode(name).buffer as ArrayBuffer,
        mimeType: 'application/pdf',
        name: `${name}.pdf`,
      },
      thumb: null,
    })
    return [
      { type: 'text', text: `Read ${name}` },
      { type: 'ref', ref: { kind: 'attachment', attachment } },
    ]
  }

  /** Sends the file in a session, a new one by default, and waits for the end of its turn. */
  const send = async (name: string, sessionId?: string): Promise<string> => {
    const id = sessionId ?? (await create())
    await window.open(id)
    await window.untilStatus(id, 'ready')
    await window.request('sessions.queue', { sessionId: id, content: await withFile(name) })
    await window.until(() => linked(window.entries(id)).length === 1)
    await window.untilStatus(id, 'ready')
    return id
  }

  /** A Bot that has done a job, in a session the user may write in too. */
  const botWithJob = async () => {
    await window.request('projects.add', { path: host.project })
    const { id: botId } = await window.request('bots.create', {
      name: 'Dev',
      handle: 'dev',
      agentId: 'fake-agent',
      grants: [{ kind: 'computer', hostId: null, level: 'read' }],
    })
    const { id } = await window.request('bots.dispatch', {
      botId,
      targetHostId: null,
      projectPath: host.project,
      title: 'Check it',
      prompt: 'Check it',
    })
    const job = () =>
      window.events.findLast(
        (event): event is Extract<HostEvent, { type: 'bot.request' }> =>
          event.type === 'bot.request' && event.request.id === id,
      )?.request
    await window.until(() => job()?.status === 'delivered')
    const work = job()!.sessionId!
    await window.request('sessions.setBotWorkVisibility', {
      sessionId: work,
      visibility: 'project',
    })
    return { botId, work, job }
  }

  return {
    host,
    window,
    create,
    withFile,
    send,
    botWithJob,
    /** What the files a session sent hold, read where its messages say they are. */
    read: async (sessionId: string): Promise<string[]> => {
      await window.open(sessionId)
      return Promise.all(linked(window.entries(sessionId)).map((file) => readFile(file, 'utf8')))
    },
    sweep: () => host.host.attachments.sent.sweep(),
    /** Waits for what taking sessions away set off: their threads go first, then their files. */
    settled: async () => {
      await host.host.threads!.flush()
      await host.host.attachments.sent.sweep()
    },
    stop: async () => {
      await host.stop()
      vi.useRealTimers()
    },
  }
}

/** As `start`, on a computer whose clock is 31 days behind. */
function startLastMonth(): ReturnType<typeof start> {
  vi.setSystemTime(Date.now() - 31 * DAY_MS)
  return start()
}

const digest = (name: string): string => createHash('sha256').update(name).digest('hex')
const sentFile = (name: string): string =>
  path.join(dir, 'attachments', 'sent', `${digest(name)}.pdf`)

/** Puts a file among the sent ones, last sent so many days ago. */
async function addSent(name: string, days: number): Promise<void> {
  await mkdir(path.dirname(sentFile(name)), { recursive: true })
  await writeFile(sentFile(name), name)
  const at = new Date(Date.now() - days * DAY_MS)
  await utimes(sentFile(name), at, at)
}

/** What the sent files there are hold. */
const sentFiles = async (): Promise<string[]> => {
  const folder = path.join(dir, 'attachments', 'sent')
  const names = await readdir(folder)
  return (await Promise.all(names.map((n) => readFile(path.join(folder, n), 'utf8')))).sort()
}

const hasDraft = (name: string): Promise<boolean> =>
  stat(path.join(dir, 'attachments', `${digest(name)}.pdf`)).then(
    () => true,
    () => false,
  )

it('keeps the files of every kind of session, sent 31 days ago', async () => {
  const before = await startLastMonth()
  const plain = await before.send('plain')
  const archived = await before.send('archived')
  await before.window.request('sessions.archive', { sessionId: archived })
  const restored = await before.send('restored')
  await before.window.request('sessions.archive', { sessionId: restored })
  const { botId, work } = await before.botWithJob()
  await before.send('work', work)
  const { sessionId: chat } = await before.window.request('bots.sendMain', {
    botId,
    text: 'Read chat',
    content: await before.withFile('chat'),
  })
  await before.window.open(chat)
  await before.window.until(() => linked(before.window.entries(chat)).length === 1)

  // Neither a session nobody wrote in nor a draft has sent anything; a queued message will.
  await before.create()
  await before.withFile('draft')
  const waiting = await before.create()
  await before.window.open(waiting)
  await before.window.untilStatus(waiting, 'ready')
  await before.window.request('sessions.prompt', {
    sessionId: waiting,
    content: [{ type: 'text', text: '/cancel' }],
  })
  await before.window.untilStatus(waiting, 'running')
  const queued = await before.withFile('queued')
  await before.window.request('sessions.queue', { sessionId: waiting, content: queued })
  await before.window.request('sessions.cancel', { sessionId: waiting })
  await before.window.until(() => before.window.thread(waiting).session.queuePaused)
  await before.stop()
  await addSent('of no session', 31)

  const today = await start()
  await today.window.request('sessions.unarchive', { sessionId: restored })
  await today.sweep()
  expect(await sentFiles()).toEqual(['archived', 'chat', 'plain', 'restored', 'work'])
  for (const [id, name] of Object.entries({
    [plain]: 'plain',
    [archived]: 'archived',
    [restored]: 'restored',
    [work]: 'work',
    [chat]: 'chat',
  })) {
    expect(await today.read(id)).toEqual([name])
  }
  expect(await hasDraft('draft')).toBe(false)
  await today.window.open(waiting)
  await today.window.request('sessions.resumeQueue', { sessionId: waiting })
  await today.window.until(() => linked(today.window.entries(waiting)).length === 1)
  expect(await today.read(waiting)).toEqual(['queued'])
})

it('removes a file with the last session that sent it', async () => {
  const { window, send, read } = await start()
  const first = await send('shared')
  const second = await send('shared')
  const last = await send('last')
  await send('other')
  await window.request('sessions.archive', { sessionId: second })

  await window.request('sessions.delete', { sessionId: first })
  await window.request('sessions.delete', { sessionId: last })
  await expect.poll(sentFiles).toEqual(['other', 'shared'])
  expect(await read(second)).toEqual(['shared'])

  await window.request('sessions.delete', { sessionId: second })
  await expect.poll(sentFiles).toEqual(['other'])
})

it('keeps the files of a Bot that moves to another computer', async () => {
  const { host, window, send, withFile, botWithJob, read } = await start()
  const target = {
    hostId: 'devbox',
    name: 'DevBox',
    version: SINCE_KETTU_0_1_109,
    platform: process.platform,
    online: true,
    self: false,
    projects: [],
    agents: [],
    load: null,
  }
  // The other computer takes the Bot in.
  host.host.botRemoteCall = async (call) => ({
    ok: true,
    data:
      call.kind === 'list_targets'
        ? [target]
        : call.kind === 'move_bot'
          ? {
              moveVerification: {
                workspace: expectedMoveChecks(call.bundle.workspace),
                memory: expectedMoveChecks(call.bundle.memory),
                avatars: [],
                preservesExecutable: true,
              },
            }
          : null,
  })
  const { botId, work } = await botWithJob()
  await send('work', work)
  const { sessionId: chat } = await window.request('bots.sendMain', {
    botId,
    text: 'Read chat',
    content: await withFile('chat'),
  })
  await window.open(chat)
  await window.until(() => linked(window.entries(chat)).length === 1)
  await window.untilStatus(chat, 'ready')
  const last = await send('last')

  await window.request('bots.moveHome', { botId, hostId: target.hostId })
  // Files are looked at in turn, so once this one is gone the Bot's have been.
  await window.request('sessions.delete', { sessionId: last })
  await expect.poll(sentFiles).toEqual(['chat', 'work'])
  expect(await read(work)).toEqual(['work'])
})

type Started = Awaited<ReturnType<typeof start>>

/** What takes a session off the list while its agent still has the conversation. */
const removals: {
  what: string
  options?: TestHostOptions
  /** The session the file is sent in; a new one of the project by default. */
  session?: (on: Started) => Promise<string>
  remove: (on: Started, sessionId: string) => Promise<void>
}[] = [
  {
    what: 'removing every session',
    remove: ({ window }) => window.request('sessions.removeAll', undefined),
  },
  {
    what: 'removing its project',
    remove: ({ host, window }) => window.request('projects.remove', { path: host.project }),
  },
  {
    what: 'deleting it, which its agent cannot do',
    options: { agentEnv: { FAKE_AGENT_WITHOUT: 'delete' } },
    remove: async ({ window }, sessionId) => {
      await window.request('sessions.delete', { sessionId })
    },
  },
  {
    what: 'deleting a Bot job, which its agent cannot do',
    options: { agentEnv: { FAKE_AGENT_WITHOUT: 'delete' } },
    session: async ({ botWithJob }) => (await botWithJob()).work,
    remove: async ({ window }, sessionId) => {
      const { requests } = await window.request('bots.list', undefined)
      const request = requests.find((item) => item.sessionId === sessionId)!
      await window.request('bots.deleteRequests', { requestIds: [request.id] })
    },
  },
]

it.each(removals)('opens the file of a session imported again after $what', async (removal) => {
  vi.setSystemTime(Date.now()) // a host started on the real clock would stay on it
  const on = await start(removal.options)
  const { host, window, send, create, settled, read } = on
  await window.request('projects.add', { path: host.project })
  const sessionId = await send('file', await (removal.session?.(on) ?? create(host.project)))
  const acpSessionId = window.thread(sessionId).session.acpSessionId!
  await removal.remove(on, sessionId)
  await settled()

  const { id } = await window.request('sessions.import', {
    agentId: 'fake-agent',
    acpSessionId,
    projectPath: host.project,
  })
  expect(id).not.toBe(sessionId)
  expect(await read(id)).toEqual(['file'])
})

it('keeps the files a session names when importing it fails', async () => {
  const { host, window, settled } = await start()
  await addSent('file', 1)
  vi.spyOn(host.host.projects, 'add').mockRejectedValueOnce(new Error('The disk is full'))
  const text = `Read ${pathToFileURL(sentFile('file')).href}`
  await expect(
    window.request('sessions.import', {
      agentId: 'fake-agent',
      acpSessionId: 'earlier',
      projectPath: host.project,
      tier: 'replica',
      replica: { turns: [{ role: 'user', text }] },
    }),
  ).rejects.toThrow('The disk is full')
  await settled()
  expect(await sentFiles()).toEqual(['file'])
})

it('keeps every file once a session in the list is damaged', async () => {
  const before = await startLastMonth()
  await before.send('plain')
  await before.withFile('draft')
  await before.stop()
  await addSent('of no session', 31)
  const list = path.join(dir, 'state', 'sessions.json')
  const { version, sessions } = JSON.parse(await readFile(list, 'utf8'))
  await writeFile(list, JSON.stringify({ version, sessions: [...sessions, { id: 'damaged' }] }))

  // The second start finds nothing damaged in the list any more, only the copy beside it.
  for (const listed of [1, 2]) {
    const today = await start()
    expect(await today.window.request('sessions.list', {})).toHaveLength(listed)
    await today.sweep()
    expect(await sentFiles()).toEqual(['of no session', 'plain'])
    expect(await hasDraft('draft')).toBe(true)
    await today.create()
    await today.stop()
  }
})

it('keeps the files of sessions the first versions stored, which lack every later field', async () => {
  const at = Date.now() - 400 * DAY_MS
  const names = ['first', 'second']
  for (const name of [...names, 'of no session']) await addSent(name, 400)
  await mkdir(path.join(dir, 'state'), { recursive: true })
  const threads = path.join(dir, 'state', 'threads.db')
  const db = new DatabaseSync(threads)
  db.exec(`BEGIN; ${schemaAt(1)} PRAGMA user_version = 1; COMMIT;`)
  for (const id of names) {
    const text = `Read ${pathToFileURL(sentFile(id)).href}`
    const entry = { kind: 'user', id: 'u1', content: [{ type: 'text', text }] }
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, 1, ?)').run(id, 'fake-agent', id, '{}', at)
    db.prepare('INSERT INTO entries VALUES (?, 0, 0, ?, ?, ?)').run(
      id,
      entry.id,
      entry.kind,
      JSON.stringify(entry),
    )
  }
  db.close()
  const sessions = names.map((id) => ({
    id,
    agentId: 'fake-agent',
    acpSessionId: id,
    projectPath: dir,
    title: null,
    createdAt: at,
    updatedAt: at,
    lastViewedAt: null,
    parentId: null,
    origin: 'user',
    description: null,
    branch: null,
  }))
  const list = path.join(dir, 'state', 'sessions.json')
  await writeFile(list, JSON.stringify({ version: 1, sessions }))

  const today = await start()
  await today.sweep()
  expect(await sentFiles()).toEqual(names)
  await today.stop()

  // Once the thread of one is gone, any file may have been sent in it.
  await addSent('of no session', 400)
  const later = new DatabaseSync(threads)
  later.exec("PRAGMA foreign_keys = ON; DELETE FROM threads WHERE session_id = 'second'")
  later.close()
  const next = await start()
  await next.sweep()
  expect(await sentFiles()).toEqual([...names, 'of no session'].sort())
})

/**
 * A Claude Code SDK test double that persists transcripts and message history across host
 * restarts, forks into a new session on rewind while leaving the original intact, and deletes only
 * the session id requested.
 */
async function claudeAgent() {
  const configDir = await tempFolder('yuyu-claude-sent-')
  const projectsDir = path.join(configDir, 'projects', 'test-project')
  const sdkDir = path.join(configDir, 'sdk')
  await mkdir(projectsDir, { recursive: true })
  await mkdir(sdkDir, { recursive: true })
  await writeFile(path.join(sdkDir, 'package.json'), JSON.stringify({ version: '0.3.314' }))
  const sdkEntry = path.join(sdkDir, 'sdk.mjs')

  const sdk = new FakeClaudeSdk()
  const transcripts = new Map<string, TranscriptRecord[]>()
  let nextReply = 0
  let nextFork = 0
  let nextCopyUuid = 0

  const writeTranscript = async (sessionId: string): Promise<void> => {
    const records = transcripts.get(sessionId) ?? []
    await writeFile(
      path.join(projectsDir, `${sessionId}.jsonl`),
      records.map((record) => JSON.stringify(record)).join('\n'),
    )
  }

  const cwds = new Map<string, string>()

  const syncHistory = (sessionId: string, cwd?: string): void => {
    if (cwd) cwds.set(sessionId, cwd)
    const records = transcripts.get(sessionId) ?? []
    const stored: StoredMessage[] = records
      .filter((record) => record.type === 'user' || record.type === 'assistant')
      .map((record) => ({
        type: record.type as 'user' | 'assistant',
        uuid: String(record.uuid),
        session_id: sessionId,
        message: record.message,
        parent_tool_use_id: null,
      }))
    sdk.history.set(sessionId, stored)
    sdk.infos.set(sessionId, {
      sessionId,
      summary: sessionId,
      lastModified: Date.now(),
      cwd: cwds.get(sessionId),
    })
  }

  const origDelete = sdk.deleteSession.bind(sdk)
  sdk.deleteSession = async (sessionId, options) => {
    await origDelete(sessionId, options)
    transcripts.delete(sessionId)
    sdk.infos.delete(sessionId)
  }

  sdk.forkSession = async (sessionId, forkOptions) => {
    sdk.calls.push({ method: 'forkSession', args: [sessionId, forkOptions] })
    const source = transcripts.get(sessionId) ?? []
    const cutIndex = forkOptions.upToMessageId
      ? source.findIndex((record) => record.uuid === forkOptions.upToMessageId)
      : source.length - 1
    const kept = cutIndex >= 0 ? source.slice(0, cutIndex + 1) : []
    const forkedId = `claude-fork-${++nextFork}`
    const uuidMap = new Map<string, string>()
    const copied: TranscriptRecord[] = kept.map((record) => {
      const oldUuid = String(record.uuid)
      const newUuid = `f${nextFork}-${++nextCopyUuid}`
      uuidMap.set(oldUuid, newUuid)
      const oldParent = typeof record.parentUuid === 'string' ? record.parentUuid : null
      return {
        ...record,
        uuid: newUuid,
        parentUuid: oldParent ? (uuidMap.get(oldParent) ?? null) : null,
        forkedFrom: { sessionId, messageUuid: oldUuid },
      }
    })
    transcripts.set(forkedId, copied)
    syncHistory(forkedId, forkOptions.dir)
    await writeTranscript(forkedId)
    return { sessionId: forkedId }
  }

  sdk.script = (query, input) => {
    const list = transcripts.get(query.sessionId) ?? []
    const lastUuid = (list.at(-1)?.uuid as string | undefined) ?? null
    const replyUuid = `a-${++nextReply}`
    const replyText = `reply-${nextReply}`
    list.push(
      {
        type: 'user',
        uuid: input.uuid,
        parentUuid: lastUuid,
        message: { role: 'user', content: input.message.content },
      },
      {
        type: 'assistant',
        uuid: replyUuid,
        parentUuid: input.uuid,
        message: { role: 'assistant', content: [{ type: 'text', text: replyText }] },
      },
    )
    transcripts.set(query.sessionId, list)
    syncHistory(query.sessionId, query.options.cwd)
    query.running()
    void writeTranscript(query.sessionId).then(() => {
      query.emit({
        type: 'assistant',
        message: {
          id: `msg_${replyUuid}`,
          model: 'claude-opus-5',
          content: [{ type: 'text', text: replyText }],
        },
        parent_tool_use_id: null,
        uuid: replyUuid,
        session_id: query.sessionId,
      })
      query.finish()
    })
  }

  const driver: HostedDriver = {
    kind: 'hosted',
    connect: (context) =>
      new ClaudeConnection(
        {
          ...context,
          spec: { ...context.spec, command: sdkEntry },
          env: {
            ...context.env,
            CLAUDE_CONFIG_DIR: configDir,
            CLAUDE_CODE_EXECUTABLE: process.execPath,
          },
          claudeSettingsDir: path.join(configDir, 'settings'),
          spawn: () => new FakeChild() as never,
        },
        async () => sdk,
      ),
  }

  const options: TestHostOptions = {
    fakeAs: ['claude-code'],
    protocols: { 'claude-code': 'claude-sdk' },
    drivers: { 'claude-sdk': driver },
  }

  return { sdk, transcripts, syncHistory, writeTranscript, options }
}

it('opens the file of an earlier removed session after a restart and deleting another that sent it', async () => {
  const claude = await claudeAgent()
  const before = await start(claude.options)
  await before.window.request('projects.add', { path: before.host.project })
  const first = await before.send('shared', await before.create(before.host.project, 'claude-code'))
  const firstAcpId = before.window.thread(first).session.acpSessionId!
  const second = await before.send('shared', await before.create(null, 'claude-code'))

  await before.window.request('projects.remove', { path: before.host.project })
  await before.settled()
  await before.stop()

  const after = await start(claude.options)
  await after.window.request('sessions.delete', { sessionId: second })
  await after.settled()

  await after.window.request('projects.add', { path: after.host.project })
  const { id } = await after.window.request('sessions.import', {
    agentId: 'claude-code',
    acpSessionId: firstAcpId,
    projectPath: after.host.project,
  })
  expect(await after.read(id)).toEqual(['shared'])
})

it('keeps the original attachment when switching back starts a new session', async () => {
  const { host, window, create, send, settled, read } = await start({ fakeAs: ['pi'] })
  await window.request('projects.add', { path: host.project })
  const sessionId = await send('original', await create(host.project))
  const original = window.thread(sessionId).session.acpSessionId
  if (!original) throw new Error('Missing original session')

  // Deletion can keep the same file again. Check which upstream session still owns it at each keep.
  const kept: (string | null)[] = []
  const sent = host.host.attachments.sent
  const keep = sent.keepSession.bind(sent)
  vi.spyOn(sent, 'keepSession').mockImplementation((id, hashes = []) => {
    if (id === sessionId && [...hashes].includes(digest('original'))) {
      kept.push(host.host.sessions.summary(id).acpSessionId)
    }
    keep(id, hashes)
  })

  const switchTo = async (agentId: 'pi' | 'fake-agent') => {
    await window.request('sessions.switchAgent', {
      sessionId,
      agentId,
      content: [{ type: 'text', text: 'Continue' }],
    })
    await window.untilStatus(sessionId, 'ready')
    return window.thread(sessionId).session.acpSessionId
  }
  const other = await switchTo('pi')
  const { connection } = await host.host.agents.ensureReady('fake-agent')
  vi.spyOn(connection, 'resumeSession').mockRejectedValueOnce(new Error('Resume failed'))
  const replacement = await switchTo('fake-agent')
  expect(replacement).toBeTruthy()
  expect(replacement).not.toBe(original)
  expect(kept).toEqual([original, other, original])

  await window.request('sessions.delete', { sessionId })
  await settled()
  const { id } = await window.request('sessions.import', {
    agentId: 'fake-agent',
    acpSessionId: original,
    projectPath: host.project,
  })
  expect(await read(id)).toEqual(['original'])
})

it('opens the file of the replaced Claude session after editing a sent message and deleting the session', async () => {
  const claude = await claudeAgent()
  const { host, window, create, send, settled, read } = await start(claude.options)
  await window.request('projects.add', { path: host.project })
  const sessionId = await send('edited', await create(host.project, 'claude-code'))
  const oldAcpId = window.thread(sessionId).session.acpSessionId!

  await window.request('sessions.queue', { sessionId, content: [{ type: 'text', text: 'second' }] })
  await window.until(
    () =>
      window
        .entries(sessionId)
        .some(
          (entry) =>
            entry.kind === 'user' &&
            entry.content[0]?.type === 'text' &&
            entry.content[0].text === 'second',
        ) && window.summary(sessionId)?.status === 'ready',
  )

  const secondEntry = window
    .entries(sessionId)
    .find(
      (entry) =>
        entry.kind === 'user' &&
        entry.content[0]?.type === 'text' &&
        entry.content[0].text === 'second',
    )!
  await window.request('sessions.rewind', { sessionId, entryId: secondEntry.id, draft: [] })
  await window.until(() => window.thread(sessionId).session.rewound?.turns === 1)

  await window.request('sessions.queue', {
    sessionId,
    content: [{ type: 'text', text: 'second edited' }],
  })
  await window.until(
    () =>
      window
        .entries(sessionId)
        .some(
          (entry) =>
            entry.kind === 'user' &&
            entry.content[0]?.type === 'text' &&
            entry.content[0].text === 'second edited',
        ) && window.summary(sessionId)?.status === 'ready',
  )
  const newAcpId = window.thread(sessionId).session.acpSessionId!
  expect(newAcpId).not.toBe(oldAcpId)

  await window.request('sessions.delete', { sessionId })
  await settled()
  expect(claude.transcripts.has(newAcpId)).toBe(false)
  expect(claude.transcripts.has(oldAcpId)).toBe(true)

  const { id } = await window.request('sessions.import', {
    agentId: 'claude-code',
    acpSessionId: oldAcpId,
    projectPath: host.project,
  })
  expect(await read(id)).toEqual(['edited'])
})

it('opens the file of the replaced session after retrying a failed first turn without models', async () => {
  const claude = await claudeAgent()
  const normalModels = claude.sdk.init.models
  claude.sdk.init = { ...claude.sdk.init, models: [] }
  const normalScript = claude.sdk.script
  let attempts = 0
  claude.sdk.script = (query, input) => {
    attempts += 1
    if (attempts === 1) {
      const list = claude.transcripts.get(query.sessionId) ?? []
      list.push({
        type: 'user',
        uuid: input.uuid,
        parentUuid: null,
        message: { role: 'user', content: input.message.content },
      })
      claude.transcripts.set(query.sessionId, list)
      claude.syncHistory(query.sessionId, query.options.cwd)
      query.running()
      void claude.writeTranscript(query.sessionId).then(() => {
        query.finish({
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['missing model'],
        })
      })
      return
    }
    normalScript(query, input)
  }

  const { host, window, create, withFile, settled, read } = await start(claude.options)
  await window.request('projects.add', { path: host.project })
  const sessionId = await create(host.project, 'claude-code')
  await window.open(sessionId)
  await window.untilStatus(sessionId, 'ready')

  await window.request('sessions.queue', { sessionId, content: await withFile('retried') })
  await window.until(
    () =>
      window
        .entries(sessionId)
        .some((entry) => entry.kind === 'notice' && entry.severity === 'error') &&
      window.summary(sessionId)?.status !== 'running',
  )
  const oldAcpId = window.thread(sessionId).session.acpSessionId!

  claude.sdk.init = { ...claude.sdk.init, models: normalModels }
  await window.request('sessions.retry', { sessionId })
  await window.until(
    () =>
      window.entries(sessionId).some((entry) => entry.kind === 'agent') &&
      window.summary(sessionId)?.status === 'ready',
  )
  const newAcpId = window.thread(sessionId).session.acpSessionId!
  expect(newAcpId).not.toBe(oldAcpId)

  await window.request('sessions.delete', { sessionId })
  await settled()
  expect(claude.transcripts.has(newAcpId)).toBe(false)
  expect(claude.transcripts.has(oldAcpId)).toBe(true)

  const { id } = await window.request('sessions.import', {
    agentId: 'claude-code',
    acpSessionId: oldAcpId,
    projectPath: host.project,
  })
  expect(await read(id)).toEqual(['retried'])
})

it('opens the file of an unopened forked import after deleting the original session', async () => {
  const claude = await claudeAgent()
  const { host, window, create, send, settled, read } = await start(claude.options)
  await window.request('projects.add', { path: host.project })
  const original = await send('forked', await create(host.project, 'claude-code'))
  const originalAcpId = window.thread(original).session.acpSessionId!

  const { id: copyId } = await window.request('sessions.import', {
    agentId: 'claude-code',
    acpSessionId: originalAcpId,
    projectPath: host.project,
    fork: true,
  })
  expect(copyId).not.toBe(original)

  // Delete the original before the forked copy has ever been opened.
  await window.request('sessions.delete', { sessionId: original })
  await settled()
  expect(claude.transcripts.has(originalAcpId)).toBe(false)

  expect(await read(copyId)).toEqual(['forked'])
})
