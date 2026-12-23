// A file sent in a conversation stays for as long as a session that names it does, however old it
// is: across restarts, in the archive and out of it again, in a Bot's chat and in its work. It goes
// with the last of those sessions, and with none while the list of them cannot be read.

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import type { ThreadEntry, UserContent } from '@shared/thread'
import { hostSettings, parseSettingsFile } from '../../main/settings-schema'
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

  const create = async (): Promise<string> =>
    (await window.request('sessions.create', { agentId: 'fake-agent', projectPath: null })).id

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
    data: call.kind === 'list_targets' ? [target] : null,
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

it('removes the files of archived work with the work, after the days the settings name', async () => {
  const before = await startLastMonth()
  const { work, job } = await before.botWithJob()
  await before.send('work', work)
  await before.send('other')
  await before.window.request('sessions.archive', { sessionId: work })
  await before.window.until(() => job()?.archivedAt != null)
  await before.stop()

  const { settings } = parseSettingsFile({ version: 1, bots: { archivedWorkRetentionDays: 30 } })
  const today = await start({
    settings: {
      ...hostSettings(settings, 'en'),
      agents: { 'fake-agent': { enabled: true } },
      initialSetupDone: true,
      downloadService: false,
      marketplaceCatalog: false,
    },
    botWorkRetentionStartupDelayMs: 1,
    botWorkRetentionIntervalMs: 20,
  })
  await today.window.request('bots.list', undefined)
  await expect.poll(sentFiles, { timeout: 10_000 }).toEqual(['other'])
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

  // The next start lists only what came after the damage, and says nothing of it any more.
  for (const listed of [0, 1]) {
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
