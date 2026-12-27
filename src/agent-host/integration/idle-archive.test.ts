// Archiving what was left alone, over a whole host: beside plain sessions, the chats next to a
// Bot's main one and the workflow tasks that ended go too, each in its own list as well.
import { watch as fsWatch } from 'node:fs'
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { areIdleArchiveBackupFiles, type IdleArchiveDays } from '@shared/idle-archive'
import type { HostSettings } from '@shared/settings'
import type { AgentTerminal } from '@shared/terminal-agent'
import type { TaskView } from '@shared/workflow'
import { hostSettings, parseSettingsFile } from '../../main/settings-schema'
import {
  IDLE_ARCHIVE_SETTLE_MS,
  IDLE_ARCHIVE_TICK_MS,
  IDLE_DAY_MS,
  IdleArchiver,
} from '../sessions/idle-archive'
import type { SessionsFile } from '../storage'
import { UnreadableEntries } from '../unreadable'
import {
  startTestHost,
  type TestHost,
  type TestHostOptions,
  type TestPort,
} from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })
const PATIENT = { timeout: 10_000 } // a second, the default, is short on a busy runner

const hosts: TestHost[] = []
let ticks: MockInstance<IdleArchiver['tick']>
/** The terminals each session has open. */
let terminals: Record<string, Partial<AgentTerminal>[]>

beforeEach(() => {
  ticks = vi.spyOn(IdleArchiver.prototype, 'tick')
  terminals = {}
  vi.setSystemTime(Date.now() - 100 * IDLE_DAY_MS)
})

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  ticks.mockRestore()
  vi.useRealTimers()
})

/** What the host gets from a settings file that archives after `days`, agreed to for `confirmed`. */
function settingsWith(
  days: IdleArchiveDays | null,
  confirmed: IdleArchiveDays | null = days,
): HostSettings {
  const general = { archiveInactiveDays: days, archiveInactiveConfirmedDays: confirmed }
  return {
    ...hostSettings(parseSettingsFile({ version: 1, general }).settings, 'en'),
    agents: { 'fake-agent': { enabled: true }, gemini: { enabled: true } },
    initialSetupDone: true,
    downloadService: false,
    marketplaceCatalog: false,
  }
}

async function start(options: TestHostOptions = {}): Promise<{ host: TestHost; window: TestPort }> {
  const host = await startTestHost({
    settings: settingsWith(7),
    // A step picks only an agent whose program is there.
    fakeAs: ['gemini'],
    programVersions: { gemini: '0.68.0' },
    onTerminalCall: (call) => ({
      result: {
        kind: 'list',
        terminals: (terminals[call.sessionId] ?? []) as AgentTerminal[],
      },
    }),
    ...options,
  })
  hosts.push(host)
  const window = host.connect()
  await window.request('projects.add', { path: host.project })
  return { host, window }
}

/** Lets days go by, then the archiver look around as it does each minute, past the wait it keeps. */
async function pass(days: number): Promise<void> {
  const archiver = ticks.mock.contexts.at(-1) as IdleArchiver
  vi.setSystemTime(Date.now() + days * IDLE_DAY_MS)
  await archiver.tick()
  for (let ms = 0; ms <= IDLE_ARCHIVE_SETTLE_MS; ms += IDLE_ARCHIVE_TICK_MS) {
    vi.setSystemTime(Date.now() + IDLE_ARCHIVE_TICK_MS)
    await archiver.tick()
  }
}

/** Opens a session once its turn ended, and leaves it, as someone who read the answer does. */
async function read(window: TestPort, sessionId: string): Promise<void> {
  await window.until(() => {
    const summary = window.summary(sessionId)
    // Where memory is short, its agent is let go right after the turn.
    return summary?.lastTurn != null && ['ready', 'closed'].includes(summary.status)
  })
  await window.request('sessions.show', { sessionIds: [sessionId], opened: [sessionId] })
  await window.request('sessions.show', { sessionIds: [] })
}

const countOf = async (window: TestPort): Promise<number> =>
  (await window.request('sessions.countInactive', { days: 7 })).count

/** Waits until so many would go: an agent let go of just now still counts as in use for a moment. */
const untilCount = (window: TestPort, count: number): Promise<void> =>
  expect.poll(() => countOf(window), PATIENT).toBe(count)

const archivedAt = (window: TestPort, sessionId: string): number | null =>
  window.summary(sessionId)?.archivedAt ?? null

/** Calls one of Kettu's tools as the agent of a session does. */
async function callTool(
  host: TestHost,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const [server] = host.host.artifactService.servers(sessionId, host.project, 'all')
  if (!server || server.type !== 'http') throw new Error('Expected HTTP MCP server')
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const { result, error } = (await response.json()) as {
    result?: CallToolResult
    error?: { message: string }
  }
  if (!result) throw new Error(error?.message ?? 'Missing MCP tool result')
  return result
}

async function newSession(window: TestPort, projectPath: string, text = 'Hello'): Promise<string> {
  const { id } = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath,
    prompt: [{ type: 'text', text }],
  })
  await read(window, id)
  return id
}

it('archives a session after the days agreed to here, and nothing before', async () => {
  const { host, window } = await start({ settings: settingsWith(null) })
  const left = await newSession(window, host.project)
  const typing = await newSession(window, host.project)
  terminals[typing] = [{ exitCode: null, busy: false, password: false, opener: 'user' }]
  await pass(8)
  // What it would take is told before it is on.
  await untilCount(window, 1)
  expect(archivedAt(window, left)).toBeNull()

  // The choice came from another computer.
  await host.host.updateSettings(settingsWith(7, null))
  await pass(0)
  expect(archivedAt(window, left)).toBeNull()

  await host.host.updateSettings(settingsWith(7))
  await pass(0)
  await window.until(() => archivedAt(window, left) !== null)
  expect(archivedAt(window, typing)).toBeNull()
  expect(await countOf(window)).toBe(0)
})

/** A Bot that does one thing at a time, its main chat begun and read. */
async function newBot(host: TestHost, window: TestPort) {
  const bot = await window.request('bots.create', {
    name: 'Docs',
    handle: 'docs',
    agentId: 'fake-agent',
    grants: [{ kind: 'project', hostId: null, path: host.project, level: 'commands' }],
    limits: { maxConcurrent: 1 },
  })
  const sent = await window.request('bots.sendMain', { botId: bot.id, text: 'Hello' })
  await read(window, sent.sessionId!)
  return {
    id: bot.id,
    main: sent.sessionId!,
    async chat(text: string): Promise<{ chatId: string; id: string }> {
      const { chatId } = await window.request('bots.newChat', { botId: bot.id })
      const { sessionId } = await window.request('bots.sendChat', { botId: bot.id, chatId, text })
      await read(window, sessionId)
      return { chatId, id: sessionId }
    },
    /** Has the agent of a chat hand out work that goes on; resolves once it runs or waits. */
    async handOut(sessionId: string, status: 'running' | 'queued'): Promise<void> {
      const work = await callTool(host, sessionId, 'start_session', {
        project: host.project,
        title: 'Keep at it',
        prompt: '/error --silent --hold 600000',
      })
      expect(work.isError).toBeFalsy()
      await window.until(() =>
        window.events.some(
          (event) =>
            event.type === 'bot.request' &&
            event.request.source.sessionId === sessionId &&
            event.request.status === status,
        ),
      )
      await read(window, sessionId)
    },
  }
}

/** Which of a Bot's chats its list holds as archived, by their sessions. */
async function chatsOf(window: TestPort, botId: string): Promise<Record<string, boolean>> {
  const { chats } = await window.request('bots.get', { botId })
  return Object.fromEntries((chats ?? []).map((item) => [item.sessionId, item.archived]))
}

it("archives the chats beside a Bot's main one, in its list and with their sessions", async () => {
  const { host, window } = await start()
  const bot = await newBot(host, window)
  const left = await bot.chat('Look at the docs')
  const unread = await bot.chat('Look again')
  const working = await bot.chat('Hand it out')
  await bot.handOut(working.id, 'running')
  // The clock stands still by itself, and an answer is unread for being later than the last look.
  const later = Date.now() + 60_000
  vi.setSystemTime(later)
  await window.request('bots.sendChat', {
    botId: bot.id,
    chatId: unread.chatId,
    text: 'And once more',
  })
  await window.until(() => {
    const summary = window.summary(unread.id)
    return summary?.attention === 'unread' && summary.updatedAt === later
  })

  const stay = [bot.main, unread.id, working.id]
  const open = Object.fromEntries([left.id, ...stay].map((id) => [id, false]))
  await pass(6)
  expect(await chatsOf(window, bot.id)).toEqual(open)
  vi.setSystemTime(Date.now() + 2 * IDLE_DAY_MS)
  await untilCount(window, 1)
  await pass(0)
  expect(await chatsOf(window, bot.id)).toEqual({ ...open, [left.id]: true })
  await window.until(() => archivedAt(window, left.id) !== null)
  for (const id of stay) expect(archivedAt(window, id)).toBeNull()
  expect(await countOf(window)).toBe(0)

  await window.request('bots.restoreChat', { botId: bot.id, chatId: left.chatId })
  await window.until(() => archivedAt(window, left.id) === null)
  await pass(6)
  expect(await chatsOf(window, bot.id)).toEqual(open)
  await pass(1)
  expect(await chatsOf(window, bot.id)).toEqual({ ...open, [left.id]: true })
})

it('keeps what gave a Bot work that waits in line, also after a restart', async () => {
  const userDataPath = await tempFolder('yuyu-idle-archive-')
  const first = await start({ userDataPath })
  const bot = await newBot(first.host, first.window)
  const left = await bot.chat('Look at the docs')
  await bot.handOut(bot.main, 'running')
  const waiting = await bot.chat('Hand it out')
  await bot.handOut(waiting.id, 'queued')
  const session = await newSession(first.window, first.host.project)
  const handoff = await callTool(first.host, session, 'handoff_to_bot', {
    bot: bot.id,
    text: 'Go on with the docs',
  })
  expect(handoff.isError).toBeFalsy()
  await read(first.window, session)
  // The restart cuts the first one off, and a paused Bot does not go on with the next.
  await first.window.request('bots.setPaused', { botId: bot.id, paused: true })
  await first.host.stop()

  const { window } = await start({ userDataPath })
  await window.request('bots.list', undefined)
  vi.setSystemTime(Date.now() + 8 * IDLE_DAY_MS)
  await untilCount(window, 1)
  await pass(0)
  expect(await chatsOf(window, bot.id)).toEqual({
    [bot.main]: false,
    [left.id]: true,
    [waiting.id]: false,
  })
  const { summary } = await window.request('sessions.summary', { sessionId: session })
  expect(summary?.archivedAt).toBeNull()
})

const SHIP = [
  'format: 2',
  'name: Ship',
  'steps:',
  '  - id: build',
  '    name: Build',
  '    prompt: Build it.',
  '    next: check',
  '  - id: check',
  '    name: Check',
  '    prompt: Check it.',
  '    next: done',
].join('\n')

const ASK = [
  'format: 2',
  'name: Ask',
  'steps:',
  '  - id: ask',
  '    name: Ask',
  '    mode: input',
  '    prompt: Is it good?',
  '    next: done',
].join('\n')

async function startTask(window: TestPort, projectPath: string, text: string): Promise<string> {
  const { entry } = await window.request('workflows.save', { text, approve: true })
  const task = await window.request('tasks.start', {
    projectPath,
    workflowId: entry.id,
    text: 'Ship the export button',
    agentId: 'gemini',
    options: {},
    permissionMode: 'ask',
    worktree: false,
  })
  return task.id
}

const taskOf = (window: TestPort, taskId: string): Promise<TaskView> =>
  window.request('tasks.get', { taskId })

/** Has the agent of each step report it done, until the task ends; resolves to their sessions. */
async function finish(host: TestHost, window: TestPort, taskId: string): Promise<string[]> {
  const steps: string[] = []
  for (const n of [0, 1]) {
    // The ID is visible during startup. Reporting then can cancel the still-starting turn.
    const id = await vi.waitUntil(async () => {
      const round = (await taskOf(window, taskId)).rounds[n]
      return round?.state === 'working' || round?.stuck?.reason === 'no_report'
        ? round.sessionId
        : null
    }, PATIENT)
    const report = async () =>
      (await callTool(host, id, 'report_step', { outcome: 'done', note: 'Did it.' })).isError
    await expect.poll(report, PATIENT).toBeFalsy()
    steps.push(id)
  }
  await expect.poll(async () => (await taskOf(window, taskId)).status, PATIENT).toBe('done')
  // A turn ending after the clock jumps would make the step active for another week.
  await vi.waitFor(async () => {
    const sessions = await window.request('tasks.sessions', { taskId })
    expect(sessions.map((item) => item.id).sort()).toEqual([...steps].sort())
    for (const session of sessions) {
      expect(session.lastTurn).toBeTruthy()
      expect(['ready', 'closed']).toContain(session.status)
    }
  }, PATIENT)
  return steps
}

it('archives a workflow task that ended, whole, and leaves those that did not end', async () => {
  const { host, window } = await start()
  const ended = await startTask(window, host.project, SHIP)
  const steps = await finish(host, window, ended)
  await window.request('tasks.update', { taskId: ended, unread: false })
  const waiting = await startTask(window, host.project, ASK)
  const stopped = await startTask(window, host.project, SHIP)
  const state = async (taskId: string) => (await taskOf(window, taskId)).rounds[0]?.state
  await expect.poll(() => state(waiting), PATIENT).toBe('person')
  await expect.poll(() => state(stopped), PATIENT).toBe('stuck')
  for (const taskId of [waiting, stopped]) {
    await window.request('tasks.update', { taskId, unread: false })
  }
  const plain = await newSession(window, host.project)

  const archived = async () => {
    const tasks = (await window.request('tasks.list', undefined)).filter((item) => item.archivedAt)
    const sessions = await window.request('tasks.sessions', { taskId: ended })
    return [
      ...tasks.map((item) => item.id),
      ...sessions.filter((item) => item.archivedAt).map((item) => item.id),
    ].sort()
  }
  await pass(6)
  expect(await archived()).toEqual([])
  vi.setSystemTime(Date.now() + 2 * IDLE_DAY_MS)
  // The count the user agrees to: the plain session, and the task as one.
  await untilCount(window, 2)
  await pass(0)
  await window.until(() => archivedAt(window, plain) !== null)
  await expect.poll(archived, PATIENT).toEqual([ended, ...steps].sort())
  expect(await countOf(window)).toBe(0)

  await window.request('tasks.update', { taskId: ended, archived: false })
  expect(await archived()).toEqual([])
  await pass(6)
  expect(await archived()).toEqual([])
  await pass(1)
  expect(await archived()).toEqual([ended, ...steps].sort())

  // Run again from the archive: the sessions it goes on in are there as well.
  await window.request('tasks.retriggerStep', { taskId: ended, stepId: 'build', text: 'Once more' })
  expect(await archived()).toEqual([])
})

it('leaves a task alone while a window or a phone has it open', async () => {
  const { host, window } = await start()
  const ended = await startTask(window, host.project, SHIP)
  await finish(host, window, ended)
  await window.request('tasks.update', { taskId: ended, unread: false })
  vi.setSystemTime(Date.now() + 8 * IDLE_DAY_MS)
  await untilCount(window, 1)

  const phone = host.connect({ id: 'phone-1', name: 'Phone' })
  await phone.request('tasks.get', { taskId: ended })
  expect(await countOf(window)).toBe(0)
  await pass(0)
  expect((await taskOf(window, ended)).archivedAt).toBeNull()
  phone.disconnect()
  await untilCount(window, 1)

  await window.request('tasks.reportInUse', { taskIds: [ended] })
  await pass(3)
  expect((await taskOf(window, ended)).archivedAt).toBeNull()
  await window.request('tasks.reportInUse', { taskIds: [] })
  await pass(0)
  expect((await taskOf(window, ended)).archivedAt).toBeNull()
  await pass(1)
  expect((await taskOf(window, ended)).archivedAt).not.toBeNull()
})

/** Starts over the folder, waits past the days chosen, and tells which of these went. */
async function goneAfterRestart(
  userDataPath: string,
  sessionIds: readonly string[],
  taskIds: readonly string[] = [],
): Promise<string[]> {
  const { host, window } = await start({ userDataPath })
  await window.request('bots.list', undefined)
  await pass(8)
  expect(await countOf(window)).toBe(0)
  const gone: string[] = []
  for (const sessionId of sessionIds) {
    const { summary } = await window.request('sessions.summary', { sessionId })
    if (summary?.archivedAt) gone.push(sessionId)
  }
  for (const taskId of taskIds) if ((await taskOf(window, taskId)).archivedAt) gone.push(taskId)
  await host.stop()
  return gone
}

/** Removes the copies of what did not read, as someone with no more use for them does. */
async function removeCopies(userDataPath: string): Promise<void> {
  const state = path.join(userDataPath, 'state')
  const copies = (await readdir(state)).filter((name) => name.includes('.corrupt-'))
  expect(copies).not.toEqual([])
  for (const copy of copies) await rm(path.join(state, copy))
}

it('archives nothing while the work sent to other computers cannot be read', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const left = await newSession(window, host.project)
  await host.stop()
  // Copied only before it is written again, which sending more work does.
  await writeFile(path.join(dir, 'state', 'dispatches.json'), '{ "version": 1, ')
  expect(await goneAfterRestart(dir, [left])).toEqual([])
  expect(await goneAfterRestart(dir, [left])).toEqual([])
})

it.each([
  'agent-inbox.json',
  'bots.db',
  'bots-handoffs.json',
  'bots-requests.json',
  'returned.json',
  'threads.db',
  'workflow-suggestions.json',
])('archives nothing while %s cannot be read, or a copy from then is there', async (name) => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const left = await newSession(window, host.project)
  await host.stop()
  await writeFile(path.join(dir, 'state', name), '{ "version": 1, ')
  expect(await goneAfterRestart(dir, [left])).toEqual([])
  // By now the file reads, without what it held.
  expect(await goneAfterRestart(dir, [left])).toEqual([])
  await removeCopies(dir)
  expect(await goneAfterRestart(dir, [left])).toEqual([left])
})

it('leaves alone what a session that did not read is under, or a step of', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const parent = await newSession(window, host.project)
  const child = await newSession(window, host.project)
  const other = await newSession(window, host.project)
  const task = await startTask(window, host.project, SHIP)
  const [step] = await finish(host, window, task)
  await window.request('tasks.update', { taskId: task, unread: false })
  await host.stop()
  const file = path.join(dir, 'state', 'sessions.json')
  const saved = JSON.parse(await readFile(file, 'utf8')) as SessionsFile
  const sessions = saved.sessions.map((item) => {
    if (item.id === child) return { ...item, parentId: parent, agentId: 7 }
    return item.id === step ? { ...item, agentId: 7 } : item
  })
  await writeFile(file, JSON.stringify({ ...saved, sessions }))

  expect(await goneAfterRestart(dir, [parent, other], [task])).toEqual([other])
  expect(await goneAfterRestart(dir, [parent, other], [task])).toEqual([other])
  await removeCopies(dir)
  expect(await goneAfterRestart(dir, [parent, other], [task])).toEqual([parent, other, task])
})

it('reports the copies pausing auto-archive and resumes without restart once they are removed', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const left = await newSession(window, host.project)
  await host.stop()

  // Simulate a backup left behind from an earlier start.
  const copy = path.join(dir, 'state', 'agent-inbox.json.corrupt-2026-10-20T12-00-00-000Z.json')
  await writeFile(copy, '{ "version": 1, ')

  const restarted = await start({ userDataPath: dir })
  const w = restarted.window
  expect(await w.request('sessions.idleArchivePause', undefined)).toEqual({ files: [copy] })
  expect(await w.request('sessions.countInactive', { days: 7 })).toEqual({
    count: 0,
    paused: { files: [copy] },
  })
  await pass(8)
  expect((await w.request('sessions.summary', { sessionId: left })).summary?.archivedAt).toBeNull()

  // Removing the backup resumes auto-archive in the same host process without restarting.
  await rm(copy)
  expect(await w.request('sessions.idleArchivePause', undefined)).toEqual({ files: [] })
  expect(
    w.events.some(
      (event) => event.type === 'idleArchive.changed' && event.pause.files.length === 0,
    ),
  ).toBe(true)
  expect(await w.request('sessions.countInactive', { days: 7 })).toEqual({ count: 1 })
  await pass(1)
  expect(
    (await w.request('sessions.summary', { sessionId: left })).summary?.archivedAt,
  ).not.toBeNull()
})

interface PauseCase {
  label: string
  expectKind: 'backup' | 'live'
  corrupt: (dir: string) => Promise<void>
  /** When the existing sessions list cannot be read, create a fresh idle session after restart. */
  freshAfterRestart?: boolean
  /** The one file in `state/` to be told of, where a neighbor could be blamed instead. */
  only?: string
}

/** Puts a folder where the file belongs, which nobody can read as a file on any system. */
async function blockRead(dir: string, name: string): Promise<void> {
  await mkdir(path.join(dir, 'state', name))
}

async function addBadSession(dir: string, extra: Record<string, unknown>): Promise<void> {
  const file = path.join(dir, 'state', 'sessions.json')
  const saved = JSON.parse(await readFile(file, 'utf8')) as SessionsFile
  await writeFile(file, JSON.stringify({ ...saved, sessions: [...saved.sessions, extra] }))
}

const PAUSE_CASES: readonly PauseCase[] = [
  {
    label: 'sessions.json single corrupt entry without parentId',
    expectKind: 'backup',
    corrupt: (dir) => addBadSession(dir, { id: 'corrupt-no-parent', agentId: 7 }),
  },
  {
    label: 'sessions.json single corrupt entry without parentId and damaged-records.json deleted',
    expectKind: 'backup',
    corrupt: async (dir) => {
      await addBadSession(dir, { id: 'corrupt-no-parent', agentId: 7 })
      const once = await start({ userDataPath: dir })
      await once.host.stop()
      await rm(path.join(dir, 'state', 'damaged-records.json'), { force: true })
    },
  },
  {
    label: 'sessions.json written by a newer version',
    expectKind: 'live',
    freshAfterRestart: true,
    corrupt: (dir) =>
      writeFile(
        path.join(dir, 'state', 'sessions.json'),
        JSON.stringify({ version: 99, sessions: [] }),
      ),
  },
  {
    label: 'sessions-unreadable.json corrupt',
    expectKind: 'backup',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'sessions-unreadable.json'), 'broken'),
  },
  {
    label: 'sessions-unreadable.json that cannot be read beside a good sessions.json',
    expectKind: 'live',
    only: 'sessions-unreadable.json',
    corrupt: (dir) => blockRead(dir, 'sessions-unreadable.json'),
  },
  {
    label: 'sessions-unreadable.json that cannot be read without a sessions.json',
    expectKind: 'live',
    only: 'sessions-unreadable.json',
    freshAfterRestart: true,
    corrupt: async (dir) => {
      await rm(path.join(dir, 'state', 'sessions.json'))
      await blockRead(dir, 'sessions-unreadable.json')
    },
  },
  {
    label: 'bots-requests-unreadable.json that cannot be read',
    expectKind: 'live',
    only: 'bots-requests-unreadable.json',
    corrupt: (dir) => blockRead(dir, 'bots-requests-unreadable.json'),
  },
  {
    label: 'bots-handoffs-unreadable.json that cannot be read',
    expectKind: 'live',
    only: 'bots-handoffs-unreadable.json',
    corrupt: (dir) => blockRead(dir, 'bots-handoffs-unreadable.json'),
  },
  {
    label: 'bots.db single corrupt request row',
    expectKind: 'backup',
    corrupt: async (dir) => {
      const db = new DatabaseSync(path.join(dir, 'state', 'bots.db'))
      try {
        db.prepare(
          `INSERT INTO requests
            (id, bot_id, host_id, session_id, task_id, open, archived, created_at, updated_at,
              parent_id, source_session, thread_id, outside, json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          'req-bad-json',
          'bot-1',
          null,
          null,
          'req-bad-json',
          1,
          0,
          2_000,
          2_000,
          null,
          null,
          null,
          0,
          '{"id":"req-bad-json","botId":null}',
        )
      } finally {
        db.close()
      }
    },
  },
  {
    label: 'bots.db wholly corrupt',
    expectKind: 'backup',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'bots.db'), '{ "version": 1, '),
  },
  {
    label: 'bots-requests.json single corrupt entry',
    expectKind: 'backup',
    corrupt: (dir) =>
      writeFile(
        path.join(dir, 'state', 'bots-requests.json'),
        JSON.stringify({ version: 1, requests: [{ id: 'req-bad', botId: null }] }),
      ),
  },
  {
    label: 'bots-requests.json wholly corrupt',
    expectKind: 'backup',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'bots-requests.json'), '{ "version": 1, '),
  },
  {
    label: 'bots-handoffs.json single corrupt entry',
    expectKind: 'backup',
    corrupt: (dir) =>
      writeFile(
        path.join(dir, 'state', 'bots-handoffs.json'),
        JSON.stringify({ version: 1, handoffs: [{ id: 'ho-bad' }] }),
      ),
  },
  {
    label: 'bots-handoffs.json wholly corrupt',
    expectKind: 'backup',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'bots-handoffs.json'), '{ "version": 1, '),
  },
  {
    label: 'agent-inbox.json corrupt',
    expectKind: 'backup',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'agent-inbox.json'), '{ "version": 1, '),
  },
  {
    label: 'workflow-suggestions.json corrupt',
    expectKind: 'backup',
    corrupt: (dir) =>
      writeFile(path.join(dir, 'state', 'workflow-suggestions.json'), '{ "version": 1, '),
  },
  {
    label: 'returned.json corrupt',
    expectKind: 'backup',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'returned.json'), '{ "version": 1, '),
  },
  {
    label: 'dispatches.json corrupt',
    expectKind: 'live',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'dispatches.json'), '{ "version": 1, '),
  },
  {
    label: 'threads.db corrupt',
    expectKind: 'backup',
    corrupt: (dir) => writeFile(path.join(dir, 'state', 'threads.db'), '{ "version": 1, '),
  },
]

it.each(PAUSE_CASES)(
  'pauses auto-archive and reports real on-disk files for $label',
  async ({ expectKind, corrupt, freshAfterRestart, only }) => {
    const dir = await tempFolder('yuyu-idle-archive-')
    const { host, window } = await start({ userDataPath: dir })
    const initial = await newSession(window, host.project)
    await host.stop()

    await corrupt(dir)
    const restarted = await start({ userDataPath: dir })
    const w = restarted.window
    const target = freshAfterRestart ? await newSession(w, restarted.host.project) : initial

    // 1. Restart and advance 8 days: protected session must not be archived.
    await pass(8)
    expect(
      (await w.request('sessions.summary', { sessionId: target })).summary?.archivedAt,
    ).toBeNull()

    // 2. Every reported pause file exists on disk, and the list is non-empty.
    const { files } = await w.request('sessions.idleArchivePause', undefined)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) await expect(access(file)).resolves.toBeUndefined()
    if (only) expect(files).toEqual([path.join(dir, 'state', only)])

    if (expectKind === 'backup') {
      // 3. All reported files are backups: removing ONLY those listed resumes without restart.
      expect(areIdleArchiveBackupFiles(files)).toBe(true)
      for (const file of files) await rm(file)
      expect(await w.request('sessions.idleArchivePause', undefined)).toEqual({ files: [] })
      await pass(1)
      expect(
        (await w.request('sessions.summary', { sessionId: target })).summary?.archivedAt,
      ).not.toBeNull()
    } else {
      // 4. Live files reported: Settings will not claim moving backups away is enough.
      expect(areIdleArchiveBackupFiles(files)).toBe(false)
    }
  },
)

it('resumes via state watcher and clears the sweep wait without calling idleArchivePause', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const left = await newSession(window, host.project)
  await host.stop()

  const copy = path.join(dir, 'state', 'agent-inbox.json.corrupt-2026-10-20T12-00-00-000Z.json')
  await writeFile(copy, '{ "version": 1, ')

  const restarted = await start({ userDataPath: dir })
  const w = restarted.window
  await pass(8)
  expect((await w.request('sessions.summary', { sessionId: left })).summary?.archivedAt).toBeNull()

  // Remove the backup without calling sessions.idleArchivePause; the watcher broadcasts the change.
  await rm(copy)
  await w.until(
    () =>
      w.events.some(
        (event) => event.type === 'idleArchive.changed' && event.pause.files.length === 0,
      ),
    10_000,
  )

  // Advancing one minute (well under the 1-hour sweep interval) must archive immediately via resume().
  const archiver = ticks.mock.contexts.at(-1) as IdleArchiver
  vi.setSystemTime(Date.now() + IDLE_ARCHIVE_TICK_MS)
  await archiver.tick()
  expect(
    (await w.request('sessions.summary', { sessionId: left })).summary?.archivedAt,
  ).not.toBeNull()
})

it('resumes on the next archiver tick when the state folder cannot be watched', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const left = await newSession(window, host.project)
  await host.stop()

  const copy = path.join(dir, 'state', 'agent-inbox.json.corrupt-2026-10-20T12-00-00-000Z.json')
  await writeFile(copy, '{ "version": 1, ')

  const restarted = await start({
    userDataPath: dir,
    watchState: () => {
      throw Object.assign(new Error('watch limit reached'), { code: 'ENOSPC' })
    },
  })
  const w = restarted.window
  await pass(8)
  expect((await w.request('sessions.summary', { sessionId: left })).summary?.archivedAt).toBeNull()

  // Without a watcher or manual RPC, the next 1-minute tick refreshes pause state and archives.
  await rm(copy)
  const archiver = ticks.mock.contexts.at(-1) as IdleArchiver
  vi.setSystemTime(Date.now() + IDLE_ARCHIVE_TICK_MS)
  await archiver.tick()
  expect(
    w.events.some(
      (event) => event.type === 'idleArchive.changed' && event.pause.files.length === 0,
    ),
  ).toBe(true)
  expect(
    (await w.request('sessions.summary', { sessionId: left })).summary?.archivedAt,
  ).not.toBeNull()
})

it('archives nothing when a damaged sessions backup fails to write before refresh', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const first = await newSession(window, host.project)
  const second = await newSession(window, host.project)
  await host.stop()

  // Inject a damaged session record without parentId (session-wide hold) and fail the backup copy
  // so sessions.json stays read-only without a backup on disk before refresh runs.
  const sessionsPath = path.join(dir, 'state', 'sessions.json')
  const saved = JSON.parse(await readFile(sessionsPath, 'utf8')) as SessionsFile
  await writeFile(
    sessionsPath,
    JSON.stringify({
      ...saved,
      sessions: [...saved.sessions, { id: 'corrupt-session', agentId: 7 }],
    }),
  )
  const copySpy = vi
    .spyOn(
      UnreadableEntries.prototype as unknown as { copyOf(target: string): Promise<string> },
      'copyOf',
    )
    .mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))

  try {
    const restarted = await start({ userDataPath: dir })
    const w = restarted.window
    expect(await w.request('sessions.idleArchivePause', undefined)).toEqual({
      files: [sessionsPath],
    })
    await pass(8)
    expect(
      (await w.request('sessions.summary', { sessionId: first })).summary?.archivedAt,
    ).toBeNull()
    expect(
      (await w.request('sessions.summary', { sessionId: second })).summary?.archivedAt,
    ).toBeNull()
    await restarted.host.stop()
  } finally {
    copySpy.mockRestore()
  }

  // Once backup writes succeed on the next start, removing the backup copy resumes without restart.
  const recovered = await start({ userDataPath: dir })
  const w2 = recovered.window
  expect((await w2.request('sessions.idleArchivePause', undefined)).files).toEqual([
    expect.stringMatching(/sessions\.json\.corrupt-/),
  ])
  await removeCopies(dir)
  await w2.until(
    () =>
      w2.events.some(
        (event) => event.type === 'idleArchive.changed' && event.pause.files.length === 0,
      ),
    10_000,
  )
  await pass(8)
  expect(
    (await w2.request('sessions.summary', { sessionId: first })).summary?.archivedAt,
  ).not.toBeNull()
})

it('watches state/ only while auto-archive is enabled and closes the watcher when turned off', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host } = await start({ userDataPath: dir, settings: settingsWith(null) })
  await host.stop()

  const copy = path.join(dir, 'state', 'agent-inbox.json.corrupt-2026-10-20T12-00-00-000Z.json')
  await writeFile(copy, '{ "version": 1, ')

  const watchers: { closed: boolean }[] = []
  const watchState = (stateDir: string, listener: () => void) => {
    const entry = { closed: false }
    watchers.push(entry)
    const real = fsWatch(stateDir, { persistent: false }, listener)
    return {
      on: real.on.bind(real),
      close: () => {
        entry.closed = true
        real.close()
      },
    }
  }

  // Disabled on startup: no watcher is opened, yet Settings can still read the pause reason.
  const started = await start({ userDataPath: dir, settings: settingsWith(null), watchState })
  expect(watchers).toHaveLength(0)
  expect(await started.window.request('sessions.idleArchivePause', undefined)).toEqual({
    files: [copy],
  })
  expect(watchers).toHaveLength(0)

  // Turning auto-archive on starts watching state/.
  await started.host.host.updateSettings(settingsWith(7))
  await expect.poll(() => watchers.length, PATIENT).toBe(1)
  expect(watchers[0]!.closed).toBe(false)

  // Turning auto-archive off closes the watcher immediately.
  await started.host.host.updateSettings(settingsWith(null))
  expect(watchers[0]!.closed).toBe(true)
})

it.each([
  { label: 'with damaged-records.json', dropDamaged: false },
  { label: 'without damaged-records.json', dropDamaged: true },
])(
  'holds only the named parent when a damaged session has a valid parentId ($label)',
  async ({ dropDamaged }) => {
    const dir = await tempFolder('yuyu-idle-archive-')
    const { host, window } = await start({ userDataPath: dir })
    const parent = await newSession(window, host.project)
    const other = await newSession(window, host.project)
    await host.stop()

    await addBadSession(dir, { id: 'corrupt-child', parentId: parent, agentId: 7 })
    if (dropDamaged) {
      const once = await start({ userDataPath: dir })
      await once.host.stop()
      await rm(path.join(dir, 'state', 'damaged-records.json'), { force: true })
    }

    const restarted = await start({ userDataPath: dir })
    const w = restarted.window
    expect(await w.request('sessions.idleArchivePause', undefined)).toEqual({ files: [] })
    await pass(8)
    expect(
      (await w.request('sessions.summary', { sessionId: parent })).summary?.archivedAt,
    ).toBeNull()
    expect(
      (await w.request('sessions.summary', { sessionId: other })).summary?.archivedAt,
    ).not.toBeNull()
  },
)

it.each([
  {
    label: 'sessions.json read-only (newer version)',
    prepare: async (dir: string) => {
      await writeFile(
        path.join(dir, 'state', 'sessions.json'),
        JSON.stringify({ version: 99, sessions: [] }),
      )
    },
  },
  {
    label: 'sessions-unreadable.json corrupt',
    prepare: async (dir: string, stepIds: readonly string[]) => {
      const file = path.join(dir, 'state', 'sessions.json')
      const saved = JSON.parse(await readFile(file, 'utf8')) as SessionsFile
      const missing = new Set(stepIds)
      await writeFile(
        file,
        JSON.stringify({
          ...saved,
          sessions: saved.sessions.filter((item) => !missing.has(item.id)),
        }),
      )
      await writeFile(path.join(dir, 'state', 'sessions-unreadable.json'), 'broken')
    },
  },
  {
    label: 'damaged-records.json deleted after step record became unreadable',
    prepare: async (dir: string, stepIds: readonly string[]) => {
      const file = path.join(dir, 'state', 'sessions.json')
      const saved = JSON.parse(await readFile(file, 'utf8')) as SessionsFile
      const stepId = stepIds[0]!
      const sessions = saved.sessions.map((item) =>
        item.id === stepId ? { ...item, agentId: 7 } : item,
      )
      await writeFile(file, JSON.stringify({ ...saved, sessions }))
      const once = await start({ userDataPath: dir })
      await once.host.stop()
      await rm(path.join(dir, 'state', 'damaged-records.json'), { force: true })
    },
  },
])(
  'does not archive a finished task when a step session is unread ($label)',
  async ({ prepare }) => {
    const dir = await tempFolder('yuyu-idle-archive-')
    const { host, window } = await start({ userDataPath: dir })
    const task = await startTask(window, host.project, SHIP)
    const steps = await finish(host, window, task)
    await window.request('tasks.update', { taskId: task, unread: false })
    await host.stop()

    await prepare(dir, steps)
    const restarted = await start({ userDataPath: dir })
    const w = restarted.window
    await pass(8)
    expect((await taskOf(w, task)).archivedAt).toBeNull()
  },
)

it('does not fabricate a backup name when one of two damaged sessions becomes readable after notice seen', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host, window } = await start({ userDataPath: dir })
  const left = await newSession(window, host.project)
  await host.stop()

  const sessionsPath = path.join(dir, 'state', 'sessions.json')
  const saved = JSON.parse(await readFile(sessionsPath, 'utf8')) as SessionsFile
  const template = saved.sessions[0]!
  await writeFile(
    sessionsPath,
    JSON.stringify({
      ...saved,
      sessions: [
        ...saved.sessions,
        { id: 'bad-no-parent', agentId: 7 },
        { ...template, id: 'bad-second', agentId: 'later-agent' },
      ],
    }),
  )

  const first = await start({ userDataPath: dir })
  const notices = await first.window.request('sessions.unreadable', {})
  expect(notices).toHaveLength(1)
  await first.window.request('sessions.unreadable', { seen: notices.map(({ id }) => id) })
  await first.host.stop()

  // One of the two unreadable records now reads cleanly on the next start.
  const keptPath = path.join(dir, 'state', 'sessions-unreadable.json')
  await writeFile(keptPath, (await readFile(keptPath, 'utf8')).replace('later-agent', 'fake-agent'))
  vi.setSystemTime(Date.now() + 2_000)

  const second = await start({ userDataPath: dir })
  const w = second.window
  expect((await w.request('sessions.summary', { sessionId: 'bad-second' })).summary?.id).toBe(
    'bad-second',
  )
  const { files } = await w.request('sessions.idleArchivePause', undefined)
  expect(files.length).toBeGreaterThan(0)
  expect(areIdleArchiveBackupFiles(files)).toBe(true)
  for (const file of files) await expect(access(file)).resolves.toBeUndefined()

  const damagedRaw = JSON.parse(
    await readFile(path.join(dir, 'state', 'damaged-records.json'), 'utf8'),
  ) as { files: { backup: string }[] }
  for (const entry of damagedRaw.files) {
    await expect(access(path.join(dir, 'state', entry.backup))).resolves.toBeUndefined()
  }

  await removeCopies(dir)
  expect(await w.request('sessions.idleArchivePause', undefined)).toEqual({ files: [] })
  await pass(8)
  expect(
    (await w.request('sessions.summary', { sessionId: left })).summary?.archivedAt,
  ).not.toBeNull()
})

it('does not hold newly created sessions after whole-file sessions.json corruption is backed up', async () => {
  const dir = await tempFolder('yuyu-idle-archive-')
  const { host } = await start({ userDataPath: dir })
  await host.stop()

  await writeFile(path.join(dir, 'state', 'sessions.json'), '{ not json')
  const restarted = await start({ userDataPath: dir })
  const w = restarted.window
  const fresh = await newSession(w, restarted.host.project)
  expect(await w.request('sessions.idleArchivePause', undefined)).toEqual({ files: [] })
  await pass(8)
  expect(
    (await w.request('sessions.summary', { sessionId: fresh })).summary?.archivedAt,
  ).not.toBeNull()
})
