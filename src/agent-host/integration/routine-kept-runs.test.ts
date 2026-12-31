// A routine deletes the sessions of its older runs on its own, for good. One that the user may still
// need stays, however many runs it keeps, and takes none of their places. It stays too, as one of
// the user's own, once another computer deletes the routine.
import { execFile } from 'node:child_process'
import { cp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import type { HostEvent, SessionSummary } from '@shared/agent-host'
import type { RoutineDraft } from '@shared/routines'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentTerminal } from '@shared/terminal-agent'
import type { UserContent } from '@shared/thread'
import { hostSettings } from '../../main/settings-schema'
import type { AgentConnection } from '../connection'
import type { RunningTurns } from '../sessions/running-turns'
import type { Live } from '../sessions/live'
import type { SessionRecord } from '../storage'
import {
  startTestHost,
  type TestHost,
  type TestHostOptions,
  type TestPort,
} from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 30_000 })
const PATIENT = { timeout: 30_000 } // the defaults are short on a busy runner
const KEPT = 10 // the fewest a routine can keep
const SETTINGS: HostSettings = {
  ...hostSettings(DEFAULT_SETTINGS, 'en'),
  agents: { 'fake-agent': { enabled: true } },
  // A computer short of memory would let an agent go in the middle of a step.
  idleSessions: { ...DEFAULT_SETTINGS.idleSessions, release: 'never' },
  initialSetupDone: true,
  downloadService: false,
  marketplaceCatalog: false,
}

/** An agent with a mode of full access. */
const CODEX: TestHostOptions = {
  settings: { ...SETTINGS, agents: { codex: { enabled: true } } },
  fakeAs: ['codex'],
  agentEnv: { FAKE_AGENT_EXTRA_MODES: 'read-only,workspace-write,agent,agent-full-access' },
}

interface Started {
  host: TestHost
  window: TestPort
}

const hosts: TestHost[] = []
/** The sessions the user has a terminal open in. */
const terminals = new Set<string>()

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  terminals.clear()
})

async function start(options: TestHostOptions): Promise<Started> {
  const terminal = { exitCode: null, opener: 'user' } as AgentTerminal
  const host = await startTestHost({
    settings: SETTINGS,
    sessionTimings: { checkpointMs: 10 },
    onTerminalCall: ({ sessionId }) => ({
      result: { kind: 'list', terminals: terminals.has(sessionId) ? [terminal] : [] },
    }),
    ...options,
  })
  hosts.push(host)
  return { host, window: host.connect() }
}

const until = (window: TestPort, check: () => boolean) => window.until(check, PATIENT.timeout)

const untilStatus = (window: TestPort, sessionId: string, status: SessionSummary['status']) =>
  until(window, () => window.summary(sessionId)?.status === status)

async function createRoutine(window: TestPort, draft: Partial<RoutineDraft> = {}): Promise<string> {
  const { id } = await window.request('routines.create', {
    name: 'Triage',
    prompt: 'Look at the new issues',
    agentId: 'fake-agent',
    projectPath: null,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 15,
    keptRunSessions: KEPT,
    ...draft,
  })
  return id
}

/** Runs the routine one by one, each with a session that `sessions` knows by the run's name here. */
function runsOf(
  { host, window }: Started,
  routineId: string,
  sessions = new Map<string, string>(),
) {
  /** With `during`, the run goes on until it is stopped, which it is after that. */
  const run = async (name: string, during?: (session: SessionSummary) => Promise<void>) => {
    const { id: runId } = await window.request('routines.runNow', { routineId })
    const now = () =>
      window.events.findLast(
        (event): event is Extract<HostEvent, { type: 'routine.run' }> =>
          event.type === 'routine.run' && event.run.id === runId,
      )?.run
    if (during) {
      await until(window, () => window.summary(now()?.sessionId ?? '')?.status === 'running')
      await during(window.summary(now()!.sessionId!)!)
      if (now()?.endedAt == null) await window.request('routines.cancelRun', { runId })
    }
    await until(window, () => now()?.endedAt != null)
    expect(now()?.status).toBe(during ? 'cancelled' : 'succeeded')
    const sessionId = now()!.sessionId!
    sessions.set(name, sessionId)
    await untilStatus(window, sessionId, 'ready')
    return sessionId
  }
  /** The runs whose session is still here, oldest first. */
  const kept = () =>
    [...sessions].flatMap(([name, id]) => (host.host.sessions.has(id) ? [name] : []))
  return { run, kept }
}

const LATEST = Array.from({ length: KEPT }, (_, index) => `latest ${index + 1}`)

/** Writes in a session as the user, and waits for the agent's answer. */
async function write(window: TestPort, sessionId: string, text: string): Promise<void> {
  await answered(window, sessionId, () =>
    window.request('sessions.prompt', { sessionId, content: [{ type: 'text', text }] }),
  )
}

async function answered(window: TestPort, sessionId: string, send: () => Promise<unknown>) {
  await window.open(sessionId)
  const turns = () => window.entries(sessionId).filter((entry) => entry.kind === 'turn_end').length
  const before = turns()
  await send()
  await until(window, () => turns() > before)
  await untilStatus(window, sessionId, 'ready')
}

const HAND_OFF = ['post_inbox', { kind: 'hand_off', title: 'Tag the release' }] as const
const QUESTION = [
  'request_decision',
  {
    title: 'Which header?',
    context: 'For the start page',
    options: ['Wide', 'Narrow'].map((label) => ({
      id: label.toLowerCase(),
      label,
      summary: label,
      then: 'Build it',
      preview: { html: `<p>${label}</p>` },
    })),
  },
] as const

/** Has the session's agent leave the user a card, and returns its id. */
async function leave(
  { host }: Started,
  sessionId: string,
  [name, args]: typeof HAND_OFF | typeof QUESTION,
): Promise<string> {
  const [server] = host.host.artifactService.servers(sessionId, host.project)
  if (!server || server.type !== 'http') throw new Error('Expected Kettu HTTP MCP server')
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
  const payload = (await response.json()) as { result?: { structuredContent?: { id?: string } } }
  const id = payload.result?.structuredContent?.id
  if (!id) throw new Error(`${name} left no card: ${JSON.stringify(payload)}`)
  return id
}

it('keeps the sessions the user pinned, wrote in or is waited for in, besides the latest', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const sessions = new Map<string, string>()
  const first = await start({ userDataPath })
  const routineId = await createRoutine(first.window)
  const before = runsOf(first, routineId, sessions)

  const pinned = await before.run('pinned')
  await first.window.request('sessions.pin', { sessionId: pinned, pinned: true })
  const drafted = await before.run('begun to write in')
  await first.window.request('sessions.reportDrafts', { sessionIds: [drafted] })
  await write(first.window, await before.run('written in'), 'And the old ones?')
  const damaged = await before.run('written in, but damaged since')
  await write(first.window, damaged, 'And the closed ones?')
  // The answer to a card goes to the agent as a message of Kettu's, but the user gave it.
  const card = await before.run('answered on a card')
  const id = await leave(first, card, HAND_OFF)
  await answered(first.window, card, () =>
    first.window.request('agentInbox.answer', { id, answer: { text: 'Tagged v1.0' } }),
  )
  await leave(first, await before.run('card not answered'), HAND_OFF)
  await leave(first, await before.run('question not answered'), QUESTION)
  await first.host.stop()

  const db = new DatabaseSync(path.join(userDataPath, 'state', 'threads.db'))
  const { changes } = db
    .prepare(
      `UPDATE entries SET json = '{' WHERE session_id = :id AND kind = 'user' AND pos =
         (SELECT max(pos) FROM entries WHERE session_id = :id AND kind = 'user')`,
    )
    .run({ id: damaged })
  expect(changes).toBe(1)
  db.close()

  const second = await start({ userDataPath })
  const { window } = second
  const { run, kept } = runsOf(second, routineId, sessions)
  // Kettu's own messages start these turns, so that only the turn tells them from an untouched one.
  const waiting = await run('waiting for the user')
  await second.host.host.sessions.sendFromKettu(waiting, '/permission')
  await untilStatus(window, waiting, 'awaiting_permission')
  const working = await run('working')
  await second.host.host.sessions.sendFromKettu(working, '/cancel')
  await untilStatus(window, working, 'running')
  await window.request('sessions.show', { sessionIds: [await run('on screen')] })
  terminals.add(await run('with a terminal'))
  const stay = [...sessions.keys()]

  // The oldest go first, so that once this one is gone, no older one would still go.
  await run('untouched')
  for (const name of LATEST) await run(name)
  await vi.waitFor(() => expect(kept()).toEqual([...stay, ...LATEST]), PATIENT)

  // They stay for what holds them, not for good: without it they are old runs like any other.
  await window.request('sessions.pin', { sessionId: pinned, pinned: false })
  await window.request('sessions.reportDrafts', { sessionIds: [] })
  await window.request('sessions.show', { sessionIds: [] })
  terminals.clear()
  await window.request('sessions.cancel', { sessionId: working })
  await untilStatus(window, working, 'ready')
  await run('one more')
  const free = ['pinned', 'begun to write in', 'working', 'on screen', 'with a terminal']
  const still = stay.filter((name) => !free.includes(name))
  await vi.waitFor(
    () => expect(kept()).toEqual([...still, ...LATEST.slice(1), 'one more']),
    PATIENT,
  )
})

it('keeps a session while it cannot read what waits for the user', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const first = await start({ userDataPath })
  const sessionId = await runsOf(first, await createRoutine(first.window)).run('untouched')
  const stays = ({ host }: Started) => host.host.sessions.mustStay(sessionId)
  await vi.waitFor(async () => expect(await stays(first)).toBe(false), PATIENT)
  await first.host.stop()

  await writeFile(path.join(userDataPath, 'state', 'agent-inbox.json'), '{')
  expect(await stays(await start({ userDataPath }))).toBe(true)
})

it('keeps a session above one whose record did not read', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const first = await start({ userDataPath })
  const { run } = runsOf(first, await createRoutine(first.window))
  const above = await run('above')
  const alone = await run('alone')
  const stay = ({ host }: Started) =>
    Promise.all([above, alone].map((id) => host.host.sessions.mustStay(id)))
  await vi.waitFor(async () => expect(await stay(first)).toEqual([false, false]), PATIENT)
  await first.host.stop()

  const file = path.join(userDataPath, 'state', 'sessions.json')
  const saved = JSON.parse(await readFile(file, 'utf8')) as { sessions: object[] }
  saved.sessions.push({ id: 'below', parentId: above })
  await writeFile(file, JSON.stringify(saved))
  expect(await stay(await start({ userDataPath }))).toEqual([true, false])
})

async function git(cwd: string, ...args: string[]): Promise<void> {
  const identity = ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.com']
  await promisify(execFile)('git', [...identity, ...args], { cwd })
}

it('keeps the sessions whose worktree holds changes, or may hold some', async () => {
  // Kettu removes a Bot's worktree without changes soon after its run, so the test makes them during
  // it, in a turn that goes on until it is stopped.
  const started = await start({ agentEnv: { FAKE_AGENT_SCENARIO: 'cancel' } })
  const { host, window } = started
  await git(host.project, 'init', '--initial-branch=main')
  await git(host.project, 'commit', '--allow-empty', '-m', 'First')
  const bot = await window.request('bots.create', {
    name: 'Issues',
    handle: 'issues',
    agentId: 'fake-agent',
    grants: [{ kind: 'project', hostId: null, path: host.project, level: 'write' }],
  })
  const routineId = await createRoutine(window, {
    botId: bot.id,
    projectPath: host.project,
    scope: { level: 'edit', web: false },
  })
  const { run, kept } = runsOf(started, routineId)
  const runIn = (name: string, change: (folder: string) => Promise<void>) =>
    run(name, ({ worktree }) => change(worktree!.path))

  await runIn('not committed', (folder) => writeFile(path.join(folder, 'notes.md'), 'Notes'))
  await runIn('not merged', async (folder) => {
    await writeFile(path.join(folder, 'fix.ts'), 'export {}')
    await git(folder, 'add', '.')
    await git(folder, 'commit', '-m', 'Fix')
  })
  await runIn('not readable', (folder) =>
    writeFile(path.join(folder, '.git'), `gitdir: ${path.join(folder, 'gone')}`),
  )
  await runIn('nothing changed', async () => {})

  await window.request('routines.update', {
    routineId,
    changes: { botId: null, projectPath: null },
  })
  for (const name of LATEST) await run(name, async () => {})
  await vi.waitFor(
    () => expect(kept()).toEqual(['not committed', 'not merged', 'not readable', ...LATEST]),
    PATIENT,
  )
})

/** Deletes a routine as a sync does once the user deleted it on another computer. */
const deleteElsewhere = ({ host }: Started, routineId: string) =>
  host.host.routines.syncDeleteTemplate(routineId)

const modeOf = (window: TestPort, sessionId: string) =>
  window.thread(sessionId).session.config.find((option) => option.category === 'mode')?.value

it('keeps them as sessions of the user once another computer deletes the routine', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const options = { ...CODEX, userDataPath }
  const sessions = new Map<string, string>()
  const first = await start(options)
  const routineId = await createRoutine(first.window, {
    agentId: 'codex',
    permissionMode: 'full-access',
  })
  const { run } = runsOf(first, routineId, sessions)
  const pinned = await run('pinned')
  await first.window.request('sessions.pin', { sessionId: pinned, pinned: true })
  const renamed = await run('begun to write in')
  await first.window.request('sessions.rename', { sessionId: renamed, title: 'Mine' })
  await first.window.request('sessions.reportDrafts', { sessionIds: [renamed] })
  const damaged = await run('not readable')
  await run('untouched')
  await first.host.stop()

  const db = new DatabaseSync(path.join(userDataPath, 'state', 'threads.db'))
  db.prepare(`UPDATE entries SET json = '{' WHERE session_id = ? AND kind = 'user'`).run(damaged)
  db.close()
  // The pinned one waits for a limit to reset, and is from before a turn told who set it off.
  const file = path.join(userDataPath, 'state', 'sessions.json')
  const saved = JSON.parse(await readFile(file, 'utf8')) as { sessions: SessionRecord[] }
  const resetsAt = Date.now() + 24 * 3_600_000
  const waiting = saved.sessions.find(({ id }) => id === pinned)!
  waiting.lastTurn = {
    reason: 'limit',
    endedAt: Date.now(),
    limit: { window: 'five_hour', label: '5-hour', account: 'Codex', resetsAt },
    continuesAt: resetsAt,
  }
  delete waiting.turnOrigin
  await writeFile(file, JSON.stringify(saved))

  const second = await start(options)
  const again = runsOf(second, routineId, sessions)
  const written = await again.run('written in')
  await write(second.window, written, 'And the old ones?')
  expect(modeOf(second.window, written)).toBe('agent-full-access')
  await deleteElsewhere(second, routineId)
  const stay = ['pinned', 'begun to write in', 'not readable', 'written in']
  expect(again.kept()).toEqual(stay)
  await second.host.stop()

  const third = await start(options)
  const { window } = third
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
  expect(runsOf(third, routineId, sessions).kept()).toEqual(stay)
  const listed = await third.host
    .connect({ id: 'phone', name: 'Phone' })
    .request('sessions.list', {})
  expect(listed.map(({ id }) => id).sort()).toEqual([pinned, renamed, damaged, written].sort())
  for (const summary of listed) {
    expect(summary).toMatchObject({ origin: 'user', routine: null, bot: null, scratch: true })
    expect(summary.pinnedAt !== null).toBe(summary.id === pinned)
    expect(summary.title).toBe(summary.id === renamed ? 'Mine' : 'Look at the new issues')
  }
  const { hits } = await window.request('sessions.search', { query: 'new issues' })
  expect(hits.map((hit) => hit.sessionId)).toEqual(
    expect.arrayContaining([pinned, renamed, written]),
  )
  // What the routine set off does not go on without it, nor does the full access it gave.
  expect(listed.find(({ id }) => id === pinned)?.lastTurn).toMatchObject({ continuesAt: null })
  expect(third.host.host.sessions.turnOrigin(pinned)).toBe('unattended')
  expect(third.host.host.sessions.turnOrigin(written)).toBe('owner')
  for (const sessionId of [pinned, written]) {
    await write(window, sessionId, 'Go on')
    expect(modeOf(window, sessionId)).toBe('agent')
  }
})

it('stops a run at work and keeps its session and queued messages', async () => {
  const started = await start({ agentEnv: { FAKE_AGENT_SCENARIO: 'cancel' } })
  const { host, window } = started
  /** The session of a run that goes on until its routine is deleted elsewhere, after `during`. */
  const cutShort = async (during: (sessionId: string) => Promise<unknown>) => {
    const routineId = await createRoutine(window)
    await window.request('routines.runNow', { routineId })
    const working = () =>
      window.events.flatMap((event) =>
        event.type === 'session.summary' &&
        event.summary.routine?.routineId === routineId &&
        event.summary.status === 'running'
          ? [event.summary.id]
          : [],
      )[0]
    await until(window, () => working() !== undefined)
    const sessionId = working()!
    await window.open(sessionId)
    await until(window, () => window.entries(sessionId).some(({ kind }) => kind === 'agent'))
    await window.request('sessions.show', { sessionIds: [] })
    await during(sessionId)
    await deleteElsewhere(started, routineId)
    return sessionId
  }
  const untouched = await cutShort(async () => {})
  expect(host.host.sessions.summary(untouched)).toMatchObject({ origin: 'user' })

  const ways = [
    (sessionId: string) =>
      window.request('sessions.queue', {
        sessionId,
        content: [{ type: 'text', text: 'And then?' }],
      }),
    async (sessionId: string) => {
      const id = await leave(started, sessionId, HAND_OFF)
      await window.request('agentInbox.answer', { id, answer: { text: 'Tagged v1.0' } })
    },
  ]
  for (const way of ways) {
    const written = await cutShort(way)
    expect(host.host.sessions.has(written)).toBe(true)
    await untilStatus(window, written, 'ready')
    // What they wrote is still there, and waits for them now that the turn before it was stopped.
    const { session } = await window.open(written)
    expect(session).toMatchObject({ origin: 'user', queuePaused: true })
    expect(session.queue).toHaveLength(1)
  }
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
})

it('keeps the run of a Bot then without the Bot, whose own folder is no project', async () => {
  const started = await start({ agentEnv: { FAKE_AGENT_SCENARIO: 'cancel' } })
  const { host, window } = started
  await git(host.project, 'init', '--initial-branch=main')
  await git(host.project, 'commit', '--allow-empty', '-m', 'First')
  const { id: botId } = await window.request('bots.create', {
    name: 'Issues',
    handle: 'issues',
    agentId: 'fake-agent',
    grants: [{ kind: 'project', hostId: null, path: host.project, level: 'write' }],
  })
  const inProject = await createRoutine(window, {
    botId,
    projectPath: host.project,
    scope: { level: 'edit', web: false },
  })
  const { run, kept } = runsOf(started, inProject)
  const changed = await run('not committed', ({ worktree }) =>
    writeFile(path.join(worktree!.path, 'notes.md'), 'Notes'),
  )
  const cancelled = await run('cancelled by user', async () => {})
  const inOwnFolder = await createRoutine(window, { botId })
  const pinned = await runsOf(started, inOwnFolder).run('pinned', ({ id }) =>
    window.request('sessions.pin', { sessionId: id, pinned: true }),
  )
  const { worktree } = window.summary(changed)!

  await deleteElsewhere(started, inProject)
  await deleteElsewhere(started, inOwnFolder)
  expect(kept()).toEqual(['not committed', 'cancelled by user'])
  await window.request('bots.delete', { botId, keepSessions: false })
  const listed = await window.request('sessions.list', {})
  const of = (sessionId: string) => listed.find(({ id }) => id === sessionId)
  const own = { origin: 'user', bot: null, routine: null, title: 'Triage' }
  expect(of(changed)).toMatchObject({ ...own, worktree, projectPath: host.project })
  expect(of(cancelled)).toMatchObject({ ...own, projectPath: host.project })
  expect(await readFile(path.join(worktree!.path, 'notes.md'), 'utf8')).toBe('Notes')
  expect(of(pinned)).toMatchObject({ ...own, scratch: true, pinnedAt: expect.any(Number) })
  expect(await readdir(of(pinned)!.projectPath)).toEqual([])
  const projects = await window.request('projects.list', undefined)
  expect(projects.map((project) => project.path)).toEqual([host.project])
})

it('keeps it then also while its delivery is under way', async () => {
  const started = await start({ agentEnv: { FAKE_AGENT_SCENARIO: 'cancel' } })
  const { host, window } = started
  await git(host.project, 'init', '--initial-branch=main')
  await git(host.project, 'commit', '--allow-empty', '-m', 'First')
  const { id: botId } = await window.request('bots.create', {
    name: 'Issues',
    handle: 'issues',
    agentId: 'fake-agent',
    grants: [{ kind: 'project', hostId: null, path: host.project, level: 'write' }],
  })
  /** The session of a run that reported its delivery, once its routine is deleted elsewhere. */
  const delivered = async (ci: 'running' | 'done', when: 'during' | 'after') => {
    const routineId = await createRoutine(window, {
      botId,
      projectPath: host.project,
      scope: { level: 'edit', web: false },
    })
    const sessionId = await runsOf(started, routineId).run('delivered', async (session) => {
      const folder = session.worktree!.path
      await writeFile(path.join(folder, 'fix.ts'), 'export {}')
      await git(folder, 'add', '.')
      await git(folder, 'commit', '-m', 'Fix')
      await host.host.bots.reportDelivery(session.id, {
        summary: 'Fixed it',
        checks: [{ name: 'Tests', ok: true }],
        checksMs: 1000,
        rule: 'Push and wait for CI',
        steps: [
          { kind: 'push', state: 'done' },
          { kind: 'ci', state: ci },
        ],
      })
      if (when === 'during') await deleteElsewhere(started, routineId)
    })
    if (when === 'after') await deleteElsewhere(started, routineId)
    return sessionId
  }
  const kept = {
    'running, during': await delivered('running', 'during'),
    'running, after': await delivered('running', 'after'),
    'done, during': await delivered('done', 'during'),
    'done, after': await delivered('done', 'after'),
  }
  const here = () =>
    Object.entries(kept).flatMap(([name, id]) => (host.host.sessions.has(id) ? [name] : []))
  expect(here()).toEqual(Object.keys(kept))
  await window.request('bots.delete', { botId, keepSessions: false })
  expect(here()).toEqual(Object.keys(kept))
})

const FULL_ACCESS = {
  agentId: 'codex',
  permissionMode: 'full-access',
  allowSubsessions: true,
} as const

const send = (window: TestPort, sessionId: string, text: string) =>
  window.request('sessions.prompt', { sessionId, content: [{ type: 'text', text }] })

/** Waits for the answer in a session that was started with a message. */
async function untilAnswered(window: TestPort, sessionId: string): Promise<void> {
  await window.open(sessionId)
  await until(window, () => window.entries(sessionId).some(({ kind }) => kind === 'turn_end'))
  await untilStatus(window, sessionId, 'ready')
}

const LOOK_CLOSER = { prompt: 'Look closer', options: {}, report: false }

/** Has the session's agent start another, in the session's own folder without `projectPath`. */
async function startFrom({ host, window }: Started, sessionId: string, projectPath?: string) {
  const options = { ...LOOK_CLOSER, projectPath }
  const started = await host.host.sessions.startFromTool(sessionId, options)
  await untilAnswered(window, started)
  return started
}

/** Two sessions the agent of a run starts, and two more below the one in another project. */
async function startBelow(started: Started, runId: string, folder: string) {
  const { window } = started
  const besides = await startFrom(started, runId)
  const elsewhere = await startFrom(started, runId, folder)
  // An agent passes its access on while it works on what the user asked.
  await send(window, elsewhere, '/cancel')
  await untilStatus(window, elsewhere, 'running')
  const deeper = await startFrom(started, elsewhere)
  await window.request('sessions.cancel', { sessionId: elsewhere })
  await untilStatus(window, elsewhere, 'ready')
  const { id: byHand } = await window.request('sessions.create', {
    agentId: 'codex',
    projectPath: folder,
    parentId: elsewhere,
    prompt: [{ type: 'text', text: 'Look closer' }],
  })
  await untilAnswered(window, byHand)
  return { besides, elsewhere, deeper, byHand }
}

it.each(['open', 'prompt', 'mode'] as const)(
  'guards later runs during the first inspection on %s',
  async (action) => {
    const started = await start(CODEX)
    const { host, window } = started
    const routineId = await createRoutine(window, FULL_ACCESS)
    const { run } = runsOf(started, routineId)
    const ids = [await run('older'), await run('newer')]
    const phone = host.connect({ id: 'phone', name: 'Phone' })
    const sessions = host.host.sessions
    const inspect = sessions.mustStay.bind(sessions)
    let target = ''
    let result: Promise<unknown> | undefined
    vi.spyOn(sessions, 'mustStay').mockImplementationOnce(async (first) => {
      target = ids.find((id) => id !== first)!
      if (action === 'open') await phone.request('sessions.open', { sessionId: target })
      else {
        const request =
          action === 'prompt'
            ? send(window, target, 'Continue')
            : window.request('sessions.setConfigOption', {
                sessionId: target,
                optionId: 'mode',
                value: 'plan',
              })
        result = request.then(
          () => sessions.summary(target).origin,
          () => 'failed',
        )
      }
      return inspect(first)
    })
    await Promise.all([deleteElsewhere(started, routineId), deleteElsewhere(started, routineId)])
    if (action !== 'open') expect(await result).toBe('user')
    expect(sessions.summary(target)).toMatchObject({ origin: 'user', routine: null })
    expect(sessions.has(ids.find((id) => id !== target)!)).toBe(false)
  },
)

it.each([true, false])(
  'waits for the entire retained run before a child prompt (success: %s)',
  async (success) => {
    const started = await start(CODEX)
    const { host, window } = started
    const routineId = await createRoutine(window, FULL_ACCESS)
    const root = await runsOf(started, routineId).run('pinned')
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const child = await startFrom(started, root)
    const sessions = host.host.sessions
    const internal = sessions as unknown as { narrowMode(record: SessionRecord): Promise<void> }
    const narrow = internal.narrowMode.bind(sessions)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(internal, 'narrowMode').mockImplementationOnce(async (record) => {
      entered.resolve()
      await release.promise
      if (!success) throw new Error('cannot keep')
      await narrow(record)
    })
    const deleting = tryDelete(started, routineId)
    await entered.promise
    const prompt = send(window, child, 'After removal').then(
      () => sessions.summary(root).origin,
      () => 'refused',
    )
    await sessions.open(child)
    release.resolve()
    expect(await deleting).toBe(success ? 'deleted' : 'cannot keep')
    expect(await prompt).toBe(success ? 'user' : 'refused')
    if (!success) await deleteElsewhere(started, routineId)
    await window.open(child)
    expect(modeOf(window, child)).toBe('agent')
  },
)

it.each(['moved', 'left', 'switch'] as const)(
  'blocks %s writes until the family loses inherited access',
  async (action) => {
    const started = await start(CODEX)
    const { host, window } = started
    const routineId = await createRoutine(window, FULL_ACCESS)
    const root = await runsOf(started, routineId).run('pinned')
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const folder = await realpath(await tempFolder('yuyu-moved-'))
    const below = await startBelow(started, root, folder)
    const child = action === 'switch' ? below.besides : below.byHand
    if (action === 'moved')
      await window.request('sessions.setTopLevel', { sessionId: child, topLevel: true })
    if (action === 'left')
      await window.request('sessions.archive', { sessionId: below.elsewhere, subSessions: false })
    await window.open(child)
    expect(modeOf(window, child)).toBe('agent-full-access')
    const internal = host.host.sessions as unknown as {
      narrowMode(record: SessionRecord): Promise<void>
      sendPrompt(live: { id: string }): void
      beginHandoff(live: { id: string }): unknown
      runRemovals: { beforeWrite(id: string): Promise<void> | undefined }
    }
    const narrow = internal.narrowMode.bind(internal)
    const sent = vi.spyOn(internal, 'sendPrompt')
    const handoff = vi.spyOn(internal, 'beginHandoff')
    const waiting = vi.spyOn(internal.runRemovals, 'beforeWrite')
    for (const success of [false, true]) {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      vi.spyOn(internal, 'narrowMode').mockImplementationOnce(async (record) => {
        entered.resolve()
        await release.promise
        if (!success) throw new Error('cannot keep')
        await narrow(record)
      })
      const deleting = tryDelete(started, routineId)
      await entered.promise
      const sending =
        action === 'switch'
          ? window.request('sessions.switchAgent', {
              sessionId: child,
              agentId: 'codex',
              content: [{ type: 'text', text: 'After removal' }],
            })
          : send(window, child, 'After removal')
      let settled = false
      const outcome = sending
        .then(
          () => host.host.sessions.summary(root).origin,
          (error: unknown) => error,
        )
        .finally(() => {
          settled = true
        })
      try {
        await vi.waitFor(
          () =>
            expect(
              settled || waiting.mock.results.some((result) => result.value !== undefined),
            ).toBe(true),
          PATIENT,
        )
        expect(sent).not.toHaveBeenCalled()
        expect(handoff).not.toHaveBeenCalled()
        expect(settled).toBe(false)
      } finally {
        release.resolve()
        await deleting
        await outcome
      }
      expect(await deleting).toBe(success ? 'deleted' : 'cannot keep')
      if (!success) {
        expect(await outcome).toMatchObject({ code: 'busy' })
        expect(sent).not.toHaveBeenCalled()
        waiting.mockClear()
      } else {
        expect(await outcome).toBe('user')
        expect(sent).toHaveBeenCalledOnce()
        await window.open(child)
        expect(modeOf(window, child)).toBe('agent')
      }
    }
  },
)

it.each([false, true])(
  'rejects tool starts during synced removal (detached: %s)',
  async (detach) => {
    const started = await start(CODEX)
    const routineId = await createRoutine(started.window, FULL_ACCESS)
    const root = await runsOf(started, routineId).run('pinned')
    const child = await startFrom(
      started,
      root,
      await realpath(await tempFolder('yuyu-tool-child-')),
    )
    const sessions = started.host.host.sessions
    const finish = sessions.runRemovals.watch(routineId)
    try {
      await expect(sessions.startFromTool(child, { ...LOOK_CLOSER, detach })).rejects.toMatchObject(
        { code: 'not_found' },
      )
    } finally {
      finish(false)
    }
  },
)

it('releases blocked writes on shutdown and lets the session continue after restart', async () => {
  const userDataPath = await tempFolder('yuyu-removal-restart-')
  const first = await start({ ...CODEX, userDataPath })
  const routineId = await createRoutine(first.window, FULL_ACCESS)
  const root = await runsOf(first, routineId).run('pinned')
  const child = await startFrom(first, root)
  const sessions = first.host.host.sessions
  const finish = sessions.runRemovals.watch(routineId)
  const blocked = sessions.runRemovals.beforeWrite(child)
  expect(blocked).toBeDefined()
  let outcome: unknown
  const result = blocked!.catch((error: unknown) => {
    outcome = error
  })
  try {
    await first.host.stop()
    expect(outcome).toMatchObject({ code: 'busy' })
  } finally {
    finish(false)
    await result
  }
  const second = await start({ ...CODEX, userDataPath })
  await second.window.open(child)
  await write(second.window, child, 'Continue after restart')
})

it.each(
  (
    ['resumeQueue', 'retry', 'prepared', 'create', 'creating', 'adopt', 'dispatch'] as const
  ).flatMap((action) => [true, false].map((success) => ({ action, success }))),
)(
  'checks the final dispatch during revocation for $action (success: $success)',
  async ({ action, success }) => {
    const started = await start(CODEX)
    const { host, window } = started
    const routineId = await createRoutine(window, FULL_ACCESS)
    const root = await runsOf(started, routineId).run('pinned')
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const folder = await realpath(await tempFolder('yuyu-child-'))
    const child = await startFrom(started, root, folder)
    const phone = host.connect({ id: 'phone', name: 'Phone' })
    const internal = host.host.sessions as unknown as {
      narrowMode(record: SessionRecord): Promise<void>
      withCommand(
        live: Live,
        content: UserContent[],
      ): Promise<{ live: Live; content: UserContent[] }>
      runRemovals: { beforeWrite(id: string): Promise<void> | undefined }
      inheritedParentModeOf(id: string): Promise<unknown>
      runningTurns: RunningTurns
      live: Map<string, Live>
    }
    const content = (text: string): UserContent[] => [{ type: 'text', text }]
    if (action === 'resumeQueue') {
      await send(window, child, '/cancel')
      await untilStatus(window, child, 'running')
      for (const text of ['first', 'second']) {
        await window.request('sessions.queue', { sessionId: child, content: content(text) })
      }
      await window.request('sessions.cancel', { sessionId: child })
      await window.until(() => window.thread(child).session.queuePaused === true)
      await untilStatus(window, child, 'ready')
    }
    if (action === 'retry') {
      await send(window, child, '/error --silent')
      await window.untilEntry(
        child,
        (entry) => entry.kind === 'notice' && entry.cause === 'turn_failed',
      )
      await untilStatus(window, child, 'ready')
    }
    expect(modeOf(window, child)).toBe('agent-full-access')
    const connection = internal.live.get(child)!.connection!
    const prompt = connection.prompt.bind(connection)
    const sent: { text: string; mode: unknown }[] = []
    vi.spyOn(connection, 'prompt').mockImplementation((...args) => {
      const live = [...internal.live.values()].find((item) => item.record.acpSessionId === args[0])
      sent.push({
        text: JSON.stringify(args[1]),
        mode: live?.thread.session.config.find((item) => item.category === 'mode')?.value,
      })
      return prompt(...args)
    })
    const checked = vi.spyOn(internal.runRemovals, 'beforeWrite')
    const preparedId =
      action === 'adopt'
        ? (
            await window.request('sessions.prepare', {
              agentId: 'codex',
              projectPath: folder,
              parentId: child,
            })
          ).id
        : undefined
    const inherit = vi.spyOn(internal, 'inheritedParentModeOf')
    const ready = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const create = () =>
      window.request('sessions.create', {
        agentId: 'codex',
        projectPath: folder,
        parentId: child,
        preparedId,
        prompt: content('created'),
      })
    let prepared: Promise<unknown> | undefined
    if (action === 'creating') {
      const agents = host.host.agents
      const sync = agents.syncExternalConfig.bind(agents)
      vi.spyOn(agents, 'syncExternalConfig').mockImplementationOnce(async (...args) => {
        const result = await sync(...args)
        ready.resolve()
        await resume.promise
        return result
      })
      prepared = create()
      await ready.promise
    }
    if (action === 'prepared') {
      const command = internal.withCommand.bind(internal)
      vi.spyOn(internal, 'withCommand').mockImplementationOnce(async (...args) => {
        const result = await command(...args)
        ready.resolve()
        await resume.promise
        return result
      })
      prepared = send(window, child, 'prepared')
      await ready.promise
    } else if (action === 'dispatch') {
      const give = internal.runningTurns.give.bind(internal.runningTurns)
      vi.spyOn(internal.runningTurns, 'give').mockImplementationOnce(async (...args) => {
        const result = await give(...args)
        ready.resolve()
        await resume.promise
        return result
      })
      prepared = send(window, child, 'dispatch')
      await ready.promise
    }
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const narrow = internal.narrowMode.bind(internal)
    vi.spyOn(internal, 'narrowMode').mockImplementationOnce(async (record) => {
      entered.resolve()
      await release.promise
      if (!success) throw new Error('cannot keep')
      await narrow(record)
    })
    const deleting = tryDelete(started, routineId)
    await entered.promise
    const request = () =>
      action === 'resumeQueue'
        ? phone.request('sessions.resumeQueue', { sessionId: child })
        : action === 'retry'
          ? window.request('sessions.retry', { sessionId: child })
          : create()
    const sending = prepared ?? request()
    resume.resolve()
    const outcome = sending.then(
      () => 'sent',
      (error: unknown) => error,
    )
    try {
      await vi.waitFor(
        () =>
          expect(
            sent.length > 0 || checked.mock.results.some((result) => result.value !== undefined),
          ).toBe(true),
        PATIENT,
      )
      if (action === 'create' || action === 'creating')
        expect(inherit.mock.calls.some(([id]) => id === child)).toBe(false)
      expect(sent.map((item) => item.mode)).toEqual([])
    } finally {
      release.resolve()
      await deleting
      await outcome
    }
    expect(await deleting).toBe(success ? 'deleted' : 'cannot keep')
    if (!success) {
      if (action === 'dispatch') {
        // The RPC already returned before removal began. Its turn must remain retryable.
        await window.untilEntry(
          child,
          (entry) => entry.kind === 'notice' && entry.cause === 'turn_failed',
        )
        await untilStatus(window, child, 'ready')
        expect(sent).toEqual([])
        await window.request('sessions.retry', { sessionId: child })
      } else {
        expect(await outcome).toMatchObject({ code: 'busy' })
        expect(sent).toEqual([])
        if (action === 'resumeQueue')
          expect(window.thread(child).session).toMatchObject({
            queuePaused: true,
            queue: [expect.anything(), expect.anything()],
          })
        if (action === 'prepared') await send(window, child, 'prepared')
        else await request()
      }
    } else expect(await outcome).toBe('sent')
    const expected = {
      resumeQueue: ['first', 'second'],
      retry: ['/error'],
      prepared: ['prepared'],
      dispatch: ['dispatch'],
      create: ['created'],
      creating: ['created'],
      adopt: ['created'],
    }[action]
    await vi.waitFor(() => expect(sent).toHaveLength(expected.length), PATIENT)
    expect(sent.map((item) => item.mode)).toEqual(
      expected.map(() => (success ? 'agent' : 'agent-full-access')),
    )
    expected.forEach((text, index) => expect(sent[index]!.text).toContain(text))
  },
)

it('keeps a run opened during history inspection before the phone reports it shown', async () => {
  const started = await start({})
  const { host, window } = started
  const routineId = await createRoutine(window)
  const sessionId = await runsOf(started, routineId).run('untouched')
  const phone = host.connect({ id: 'phone', name: 'Phone' })
  const internals = host.host.sessions as unknown as {
    writtenInSince(record: SessionRecord): Promise<boolean>
  }
  const check = internals.writtenInSince.bind(internals)
  let opened: string | undefined
  vi.spyOn(internals, 'writtenInSince').mockImplementationOnce(async (record) => {
    await phone.request('sessions.watch', { sessionId })
    opened = (await phone.request('sessions.open', { sessionId })).session.id
    return check(record)
  })
  await deleteElsewhere(started, routineId)
  expect(opened).toBe(sessionId)
  expect(host.host.sessions.summary(sessionId)).toMatchObject({ origin: 'user', routine: null })
  await phone.request('sessions.show', { sessionIds: [sessionId] })
})

it.each(['open', 'prompt', 'queue', 'mode'] as const)(
  'protects a later run on %s while the first run is being inspected',
  async (action) => {
    const started = await start(CODEX)
    const { host, window } = started
    const { sessions } = host.host
    const routineId = await createRoutine(window, FULL_ACCESS)
    const { run, kept } = runsOf(started, routineId)
    const sessionId = await run('later')
    const first = await run('first')
    const phone = host.connect({ id: 'phone', name: 'Phone' })
    const check = sessions.mustStay.bind(sessions)
    const writable = vi.spyOn(sessions, 'assertUserWritable')
    let result: Promise<unknown> | undefined
    let early = false
    vi.spyOn(sessions, 'mustStay').mockImplementationOnce(async (id) => {
      expect(id).toBe(first)
      if (action === 'open') await phone.request('sessions.open', { sessionId })
      else {
        const request =
          action === 'mode'
            ? phone.request('sessions.setConfigOption', {
                sessionId,
                optionId: 'mode',
                value: 'plan',
              })
            : phone.request(action === 'prompt' ? 'sessions.prompt' : 'sessions.queue', {
                sessionId,
                content: [{ type: 'text', text: 'Go on' }],
              })
        let finished = false
        result = request
          .then(
            () => 'sent',
            (error: unknown) => error,
          )
          .finally(() => {
            finished = true
          })
        await new Promise((resolve) => setImmediate(resolve))
        early = finished
      }
      return check(id)
    })
    await deleteElsewhere(started, routineId)
    if (action !== 'open') {
      expect(await result).toBe('sent')
      expect(early).toBe(false)
      expect(writable.mock.calls.filter(([id]) => id === sessionId).length).toBeGreaterThanOrEqual(
        2,
      )
    }
    expect(kept()).toEqual(['later'])
    expect(sessions.summary(sessionId)).toMatchObject({ origin: 'user', routine: null })
    await window.open(sessionId)
    expect(modeOf(window, sessionId)).toBe(action === 'mode' ? 'plan' : 'agent')
  },
)

it('protects an open from the start of sync deletion, before listing runs', async () => {
  const started = await start({})
  const { host, window } = started
  const routineId = await createRoutine(window)
  const id = await runsOf(started, routineId).run('opened')
  const deleting = deleteElsewhere(started, routineId)
  await host.host.sessions.open(id)
  await deleting
  expect(host.host.sessions.summary(id)).toMatchObject({ origin: 'user', routine: null })
})

it.each(['kept', 'failed', 'stopped'])(
  'holds a child message through the whole family check (%s)',
  async (outcome) => {
    const started = await start(CODEX)
    const { host, window } = started
    const { sessions, routines } = host.host
    const routineId = await createRoutine(window, FULL_ACCESS)
    const { run } = runsOf(started, routineId)
    const later = await run('later')
    const root = await run('pinned')
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const child = await startFrom(started, root)
    const internals = sessions as unknown as {
      narrowMode(record: SessionRecord): Promise<void>
      reviveForSend(id: string): Promise<unknown>
    }
    const narrow = internals.narrowMode.bind(sessions)
    const resume = Promise.withResolvers<void>()
    const checking = Promise.withResolvers<void>()
    vi.spyOn(internals, 'narrowMode').mockImplementationOnce(async (record) => {
      checking.resolve()
      await resume.promise
      expect(record.id).toBe(root)
      if (outcome === 'failed') throw new Error('Interrupted')
      await narrow(record)
    })
    const deleting = Promise.allSettled([
      deleteElsewhere(started, routineId),
      deleteElsewhere(started, routineId),
    ])
    await checking.promise
    const revive = vi.spyOn(internals, 'reviveForSend')
    const prompt = vi.spyOn(sessions, 'prompt')
    const sent = Promise.allSettled([send(window, child, 'Continue'), send(window, later, 'Next')])
    try {
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2), PATIENT)
      expect(revive).not.toHaveBeenCalled()
      if (outcome === 'stopped') {
        await window.request('sessions.open', { sessionId: later })
        await routines.shutdown()
        expect(await sent).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
      }
    } finally {
      resume.resolve()
    }
    const results = await deleting
    if (outcome === 'kept') {
      expect(results).toMatchObject([{ status: 'fulfilled' }, { status: 'fulfilled' }])
      expect(await sent).toMatchObject([{ status: 'fulfilled' }, { status: 'fulfilled' }])
      expect(modeOf(window, child)).toBe('agent')
    } else {
      expect(results).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
      expect(await sent).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
      expect(revive).not.toHaveBeenCalled()
      if (outcome === 'stopped') {
        expect(sessions.summary(later).origin).toBe('routine')
        expect((await window.request('routines.list', undefined)).routines).toHaveLength(1)
      }
      if (outcome === 'failed') {
        await deleteElsewhere(started, routineId)
        expect(sessions.has(later)).toBe(false)
        await write(window, child, 'Fresh request')
      }
    }
  },
)

it.each(['kept', 'failed', 'stopped'])(
  'gates handoff, paused queues and prepared sends on cleanup (%s)',
  async (outcome) => {
    const started = await start({
      ...CODEX,
      fakeAs: ['codex', 'pi'],
      settings: { ...SETTINGS, agents: { codex: { enabled: true }, pi: { enabled: true } } },
    })
    const { host, window } = started
    const { sessions, routines } = host.host
    const routineId = await createRoutine(window, FULL_ACCESS)
    const root = await runsOf(started, routineId).run('pinned')
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const switching = await startFrom(started, root)
    const paused = await startFrom(started, root)
    const prompt = await startFrom(started, root)
    const queue = await startFrom(started, root)
    const content = [{ type: 'text' as const, text: 'Continue' }]
    await send(window, paused, '/cancel')
    await untilStatus(window, paused, 'running')
    const { itemId } = await window.request('sessions.queue', { sessionId: paused, content })
    await window.request('sessions.cancel', { sessionId: paused })
    await untilStatus(window, paused, 'ready')
    await until(window, () => window.thread(paused).session.queuePaused === true)
    const original = { queuePaused: true, queue: [{ id: itemId }] }
    expect(window.thread(paused).session).toMatchObject(original)

    const internals = sessions as unknown as {
      narrowMode(record: SessionRecord): Promise<void>
      withCommand(live: { id: string }, ...args: unknown[]): Promise<unknown>
      handOver(): void
      sendPrompt(): void
    }
    const narrow = internals.narrowMode.bind(sessions)
    const prepare = internals.withCommand.bind(sessions)
    const prepared = Promise.withResolvers<void>()
    const checking = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    vi.spyOn(internals, 'narrowMode').mockImplementationOnce(async (record) => {
      checking.resolve()
      await finish.promise
      if (outcome === 'failed') throw new Error('Interrupted')
      await narrow(record)
    })
    const late = Promise.withResolvers<void>()
    const command = vi.spyOn(internals, 'withCommand').mockImplementation(async (live, ...args) => {
      const result = await prepare(live, ...args)
      await (live.id === prompt && outcome !== 'kept' ? late.promise : prepared.promise)
      return result
    })
    const handoff = vi.spyOn(internals, 'handOver')
    const sent = vi.spyOn(internals, 'sendPrompt')
    const pending = Promise.allSettled([
      send(window, prompt, '/example'),
      window.request('sessions.send', { sessionId: queue, content }),
    ])
    await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(2), PATIENT)
    const deleting = Promise.allSettled([deleteElsewhere(started, routineId)])
    await checking.promise
    const writable = vi.spyOn(sessions, 'assertUserWritable')
    const actions = Promise.allSettled([
      window.request('sessions.switchAgent', { sessionId: switching, agentId: 'pi', content }),
      window.request('sessions.resumeQueue', { sessionId: paused }),
    ])
    prepared.resolve()
    try {
      await vi.waitFor(() => expect(writable.mock.calls.length).toBeGreaterThanOrEqual(2), PATIENT)
      await new Promise((resolve) => setImmediate(resolve))
      expect(handoff.mock.calls.length).toBe(0)
      expect(sent.mock.calls.length).toBe(0)
      expect(window.thread(paused).session).toMatchObject(original)
      if (outcome === 'stopped') await routines.shutdown()
    } finally {
      finish.resolve()
    }
    // Command expansion may outlast the entire failed cleanup, including its waiters.
    await deleting
    late.resolve()
    const results = [...(await pending), ...(await actions)]
    if (outcome === 'kept') {
      expect(await deleting).toMatchObject([{ status: 'fulfilled' }])
      expect(results.map(({ status }) => status)).toEqual(Array(4).fill('fulfilled'))
      expect(handoff).toHaveBeenCalledTimes(1)
      expect(sent).toHaveBeenCalledTimes(4)
      for (const id of [paused, prompt, queue]) expect(modeOf(window, id)).toBe('agent')
      for (const id of [switching, paused, prompt, queue]) expect(writable).toHaveBeenCalledWith(id)
    } else {
      expect(await deleting).toMatchObject([{ status: 'rejected' }])
      expect(results.map((result) => result.status)).toEqual(Array(4).fill('rejected'))
      if (outcome === 'failed') await deleteElsewhere(started, routineId)
      expect(handoff.mock.calls.length).toBe(0)
      expect(sent.mock.calls.length).toBe(0)
      expect(window.thread(paused).session).toMatchObject(original)
    }
  },
)

it.each(['root', 'parent', 'failed'])(
  'holds writes to detached children through cleanup at the %s',
  async (block) => {
    const options = { ...CODEX, userDataPath: await tempFolder('yuyu-detached-') }
    const started = await start(options)
    const { host, window } = started
    const { sessions } = host.host
    const routineId = await createRoutine(window, FULL_ACCESS)
    const root = await runsOf(started, routineId).run('with children')
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const folder = await realpath(await tempFolder('yuyu-kept-runs-other-'))
    const { elsewhere, byHand, deeper } = await startBelow(started, root, folder)
    const { id: besides } = await window.request('sessions.create', {
      agentId: 'codex',
      projectPath: folder,
      parentId: elsewhere,
      prompt: [{ type: 'text', text: 'Move me' }],
    })
    await untilAnswered(window, besides)
    await window.request('sessions.setTopLevel', { sessionId: besides, topLevel: true })
    await window.request('sessions.archive', { sessionId: elsewhere, subSessions: false })
    await window.request('sessions.show', { sessionIds: [] })
    const internals = sessions as unknown as {
      narrowMode(record: SessionRecord): Promise<void>
      sendPrompt(): void
    }
    const narrow = internals.narrowMode.bind(sessions)
    const sent = vi.spyOn(internals, 'sendPrompt')
    const reached = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.spyOn(internals, 'narrowMode').mockImplementation(async (record) => {
      if (record.id === (block === 'parent' ? elsewhere : root)) {
        reached.resolve()
        await resume.promise
        if (block === 'failed') throw new Error('Interrupted')
      }
      await narrow(record)
    })
    const deleting = tryDelete(started, routineId)
    await reached.promise
    const writable = vi.spyOn(sessions, 'assertUserWritable')
    const pending = Promise.allSettled([
      send(window, byHand, 'Continue'),
      window.request('sessions.queue', {
        sessionId: deeper,
        content: [{ type: 'text', text: 'Continue' }],
      }),
      window.request('sessions.setConfigOption', {
        sessionId: besides,
        optionId: 'mode',
        value: 'read-only',
      }),
    ])
    try {
      await vi.waitFor(() => expect(writable.mock.calls.length).toBeGreaterThanOrEqual(3), PATIENT)
      await new Promise((resolve) => setImmediate(resolve))
      expect(sent.mock.calls.length).toBe(0)
    } finally {
      resume.resolve()
    }
    const failed = block === 'failed'
    expect(await deleting).toBe(failed ? 'Interrupted' : 'deleted')
    expect((await pending).map(({ status }) => status)).toEqual(
      Array(3).fill(failed ? 'rejected' : 'fulfilled'),
    )
    expect(sent).toHaveBeenCalledTimes(failed ? 0 : 2)
    if (failed) {
      vi.mocked(internals.narrowMode).mockRestore()
      await deleteElsewhere(started, routineId)
    } else {
      for (const id of [byHand, deeper]) await untilStatus(window, id, 'ready')
    }
    await host.stop()
    const next = await start(options)
    for (const id of [root, elsewhere, byHand, deeper, besides]) {
      expect((await next.window.open(id)).session.origin).toBe('user')
      expect(modeOf(next.window, id)).toBe(!failed && id === besides ? 'read-only' : 'agent')
    }
  },
)

it.each(['opened', 'unopened', 'retry', 'quit', 'cancel'])(
  'finishes a published start inside sync cleanup (%s)',
  async (action) => {
    const options = { userDataPath: await tempFolder('yuyu-starting-') }
    const started = await start(options)
    const { host, window } = started
    const { sessions } = host.host
    const routineId = await createRoutine(window)
    const internals = sessions as unknown as {
      startFirst(): void
      applyStartOptions(live: { id: string }, ...args: unknown[]): Promise<unknown>
    }
    const startOptions = internals.applyStartOptions.bind(sessions)
    const published = Promise.withResolvers<string>()
    const finish = Promise.withResolvers<void>()
    vi.spyOn(internals, 'applyStartOptions').mockImplementationOnce(async (live, ...args) => {
      published.resolve(live.id)
      await finish.promise
      return startOptions(live, ...args)
    })
    const first = vi.spyOn(internals, 'startFirst')
    const { id: runId } = await window.request('routines.runNow', { routineId })
    const sessionId = await published.promise
    const stopped = vi.spyOn(sessions, 'stopRun')
    const keep = vi.spyOn(sessions, 'keepRun')
    if (action === 'retry') keep.mockRejectedValueOnce(new Error('Cannot keep'))
    const deleting = tryDelete(started, routineId)
    const phone = host.connect({ id: 'phone', name: 'Phone' })
    const interrupted = action === 'quit' || action === 'cancel'
    let quitting: Promise<void> | undefined
    try {
      await vi.waitFor(() => expect(stopped).toHaveBeenCalledWith(sessionId), PATIENT)
      await stopped.mock.results[0]!.value
      expect(keep).not.toHaveBeenCalled()
      if (action === 'opened' || interrupted) {
        expect((await phone.request('sessions.open', { sessionId })).session.id).toBe(sessionId)
      }
      if (action === 'quit') quitting = host.stop()
      if (action === 'cancel') await window.request('routines.cancelRun', { runId })
    } finally {
      finish.resolve()
    }
    if (interrupted) {
      expect(await deleting).not.toBe('deleted')
      await (quitting ?? host.stop())
      expect(first).not.toHaveBeenCalled()
      expect(keep).not.toHaveBeenCalled()
      const restarted = await start(options)
      expect(restarted.host.host.sessions.has(sessionId)).toBe(true)
      const reopened = await restarted.window.open(sessionId)
      expect(reopened.session.origin).toBe('routine')
      expect(reopened.session.queue).toEqual([])
      expect(reopened.entries.some(({ kind }) => kind === 'user')).toBe(true)
      const page = await restarted.window.request('routines.runs', { routineId })
      expect(page.runs).toMatchObject([{ sessionId, status: 'interrupted' }])
      const retried = vi.spyOn(restarted.host.host.sessions, 'keepRun')
      await deleteElsewhere(restarted, routineId)
      expect(retried).toHaveBeenCalledTimes(1)
      expect((await restarted.window.open(sessionId)).session.origin).toBe('user')
      expect(restarted.window.entries(sessionId).some(({ kind }) => kind === 'agent')).toBe(false)
      return
    }
    if (action === 'retry') {
      expect(await deleting).toBe('Cannot keep')
      expect((await window.request('routines.list', undefined)).routines).toHaveLength(1)
      await deleteElsewhere(started, routineId)
    } else expect(await deleting).toBe('deleted')
    expect(keep).toHaveBeenCalledTimes(action === 'retry' ? 2 : 1)
    expect(sessions.summary(sessionId)).toMatchObject({ origin: 'user', routine: null })
    await host.stop()
    const next = await start(options)
    expect((await next.window.open(sessionId)).session.origin).toBe('user')
  },
)

it.each(['open', 'child mode', 'untouched child'] as const)(
  'keeps a previously used run across restart (%s)',
  async (action) => {
    const options = { ...CODEX, userDataPath: await tempFolder('yuyu-run-used-') }
    const first = await start(options)
    const { window } = first
    const routineId = await createRoutine(window, FULL_ACCESS)
    const { run } = runsOf(first, routineId)
    const unused = await run('untouched')
    const root = await run('used')
    const child = action === 'open' ? null : await startFrom(first, root)
    if (!child)
      await first.host
        .connect({ id: 'phone', name: 'Phone' })
        .request('sessions.open', { sessionId: root })
    else if (action === 'child mode') {
      await window.request('sessions.setConfigOption', {
        sessionId: child,
        optionId: 'mode',
        value: 'read-only',
      })
    }
    await window.request('sessions.show', { sessionIds: [] })
    await first.host.stop()
    const next = await start(options)
    await deleteElsewhere(next, routineId)
    expect(next.host.host.sessions.has(unused)).toBe(false)
    expect((await next.window.open(root)).session.origin).toBe('user')
    if (child) {
      await next.window.open(child)
      expect(modeOf(next.window, child)).toBe(action === 'child mode' ? 'read-only' : 'agent')
    }
  },
)

it('keeps a child mode chosen while another run is being checked', async () => {
  const started = await start(CODEX)
  const { host, window } = started
  const { sessions } = host.host
  const routineId = await createRoutine(window, FULL_ACCESS)
  const { run } = runsOf(started, routineId)
  const root = await run('has a child')
  const child = await startFrom(started, root)
  const first = await run('untouched')
  const internals = sessions as unknown as {
    live: Map<string, { connection: AgentConnection }>
  }
  const { connection } = internals.live.get(child)!
  const change = connection.setConfigOption.bind(connection)
  const resume = Promise.withResolvers<void>()
  const changing = vi
    .spyOn(connection, 'setConfigOption')
    .mockImplementationOnce(async (...args) => {
      await resume.promise
      return change(...args)
    })
  const setting = window.request('sessions.setConfigOption', {
    sessionId: child,
    optionId: 'mode',
    value: 'read-only',
  })
  try {
    await vi.waitFor(() => expect(changing).toHaveBeenCalled(), PATIENT)
    await window.request('sessions.show', { sessionIds: [] })
    const check = sessions.mustStay.bind(sessions)
    vi.spyOn(sessions, 'mustStay').mockImplementationOnce(async (id) => {
      expect(id).toBe(first)
      resume.resolve()
      await setting
      return check(id)
    })
    await deleteElsewhere(started, routineId)
  } finally {
    resume.resolve()
    await setting
  }
  expect(sessions.has(first)).toBe(false)
  expect(sessions.summary(root).origin).toBe('user')
  expect(modeOf(window, child)).toBe('read-only')
})

it.each(['kept', 'failed'])(
  'rechecks a resumed queue when the running turn ends during cleanup (%s)',
  async (outcome) => {
    const started = await start(CODEX)
    const { host, window } = started
    const { sessions } = host.host
    const routineId = await createRoutine(window, FULL_ACCESS)
    const root = await runsOf(started, routineId).run('pinned')
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const sessionId = await startFrom(started, root)
    await send(window, sessionId, '/cancel')
    await untilStatus(window, sessionId, 'running')
    const { itemId } = await window.request('sessions.queue', {
      sessionId,
      content: [{ type: 'text', text: 'Continue' }],
    })
    await window.request('sessions.cancel', { sessionId })
    await until(window, () => window.thread(sessionId).session.queuePaused === true)
    await untilStatus(window, sessionId, 'ready')
    const internals = sessions as unknown as {
      live: Map<string, { connection: AgentConnection }>
      narrowMode(record: SessionRecord): Promise<void>
      drainQueue(live: { id: string }): void
      sendQueued(): void
    }
    const { connection } = internals.live.get(sessionId)!
    const prompt = connection.prompt.bind(connection)
    const turn = Promise.withResolvers<void>()
    const working = vi.spyOn(connection, 'prompt').mockImplementationOnce(async (...args) => {
      await turn.promise
      return prompt(...args)
    })
    await send(window, sessionId, 'Before the queue')
    await vi.waitFor(() => expect(working).toHaveBeenCalled(), PATIENT)
    await window.request('sessions.resumeQueue', { sessionId })
    const narrow = internals.narrowMode.bind(sessions)
    const sent = vi.spyOn(internals, 'sendQueued')
    const drain = vi.spyOn(internals, 'drainQueue')
    vi.spyOn(internals, 'narrowMode').mockImplementationOnce(async (record) => {
      turn.resolve()
      await vi.waitFor(
        () => expect(drain.mock.calls.some(([live]) => live.id === sessionId)).toBe(true),
        PATIENT,
      )
      expect(sent.mock.calls.length).toBe(0)
      if (outcome === 'failed') throw new Error('Interrupted')
      await narrow(record)
    })
    const result = await tryDelete(started, routineId)
    if (outcome === 'failed') {
      expect(result).toBe('Interrupted')
      expect(sent.mock.calls.length).toBe(0)
      expect((await window.open(sessionId)).session).toMatchObject({
        queuePaused: true,
        queue: [{ id: itemId }],
      })
    } else {
      expect(result).toBe('deleted')
      await vi.waitFor(() => expect(sent.mock.calls.length).toBe(1), PATIENT)
      expect(modeOf(window, sessionId)).toBe('agent')
    }
  },
)

async function runWithAnotherProject() {
  const started = await start(CODEX)
  const { host, window } = started
  const routineId = await createRoutine(window, FULL_ACCESS)
  const sessionId = await runsOf(started, routineId).run('untouched')
  const folder = await realpath(await tempFolder('yuyu-kept-runs-other-'))
  const below = await startFrom(started, sessionId, folder)
  await window.request('sessions.show', { sessionIds: [] })
  const internals = host.host.sessions as unknown as {
    narrowMode(record: SessionRecord): Promise<void>
    live: Map<string, { connection: AgentConnection; record: SessionRecord }>
  }
  const narrow = internals.narrowMode.bind(internals)
  const duringRevocation = async (during: () => void | Promise<void>) => {
    const lowering = vi.spyOn(internals, 'narrowMode').mockImplementationOnce(async (record) => {
      await during()
      await narrow(record)
    })
    await deleteElsewhere(started, routineId)
    expect(lowering.mock.calls.map(([record]) => record.id)).toEqual([sessionId, below])
  }
  return { host, window, sessionId, duringRevocation, internals }
}

it.each(['sessions.prompt', 'sessions.queue', 'sessions.setConfigOption'] as const)(
  'keeps a run on %s alone during revocation',
  async (method) => {
    const { host, window, sessionId, duringRevocation } = await runWithAnotherProject()
    let result: Promise<unknown> | undefined
    await duringRevocation(() => {
      const request =
        method === 'sessions.setConfigOption'
          ? window.request(method, { sessionId, optionId: 'mode', value: 'plan' })
          : window.request(method, {
              sessionId,
              content: [{ type: 'text', text: 'Continue here' }],
            })
      result = request.then(
        () => 'accepted',
        (error: unknown) => error,
      )
    })
    expect(await result).toBe('accepted')
    expect(host.host.sessions.summary(sessionId)).toMatchObject({ origin: 'user', routine: null })
    await window.open(sessionId)
    expect(modeOf(window, sessionId)).toBe(method === 'sessions.setConfigOption' ? 'plan' : 'agent')
  },
)

it('keeps a run taken over by a mode change that finishes during revocation', async () => {
  const { host, window, sessionId, duringRevocation, internals } = await runWithAnotherProject()
  await window.open(sessionId)
  expect(modeOf(window, sessionId)).toBe('agent-full-access')
  const { connection, record } = internals.live.get(sessionId)!
  const change = connection.setConfigOption.bind(connection)
  const resume = Promise.withResolvers<void>()
  const changing = vi
    .spyOn(connection, 'setConfigOption')
    .mockImplementationOnce(async (...args) => {
      await resume.promise
      return change(...args)
    })
  const setting = window.request('sessions.setConfigOption', {
    sessionId,
    optionId: 'mode',
    value: 'plan',
  })
  try {
    await vi.waitFor(() => expect(changing).toHaveBeenCalled(), PATIENT)
    await window.request('sessions.show', { sessionIds: [] })
    await duringRevocation(async () => {
      resume.resolve()
      await setting
    })
  } finally {
    resume.resolve()
    await setting
  }
  expect(host.host.sessions.summary(sessionId)).toMatchObject({ origin: 'user', routine: null })
  expect(record.permissionPolicy).toBeUndefined()
  expect(record.routineAllowSubsessions).toBeUndefined()
  expect(modeOf(window, sessionId)).toBe('plan')
})

it.each(['open', 'pin'])('keeps a run on %s during revocation', async (action) => {
  const { host, sessionId, duringRevocation } = await runWithAnotherProject()
  const phone = host.connect({ id: 'phone', name: 'Phone' })
  await duringRevocation(async () => {
    if (action === 'open') {
      await phone.request('sessions.open', { sessionId })
      await phone.request('sessions.show', { sessionIds: [sessionId] })
    } else {
      await phone.request('sessions.pin', { sessionId, pinned: true })
    }
  })
  expect(host.host.sessions.summary(sessionId)).toMatchObject({ origin: 'user', routine: null })
})

it('refuses opens, sends and mode changes when deletion starts withdrawing decisions', async () => {
  const started = await start({})
  const { host, window } = started
  const routineId = await createRoutine(window)
  const sessionId = await runsOf(started, routineId).run('untouched')
  const { decisions } = host.host.sessions as unknown as {
    decisions: { withdrawSessionDecisions(id: string): Promise<void> }
  }
  const withdraw = decisions.withdrawSessionDecisions.bind(decisions)
  let result: unknown
  let sends: PromiseSettledResult<unknown>[] = []
  vi.spyOn(decisions, 'withdrawSessionDecisions').mockImplementationOnce(async (id) => {
    result = await host.host.sessions.open(id).catch((error: unknown) => error)
    const message = { sessionId: id, content: [{ type: 'text' as const, text: 'Too late' }] }
    sends = await Promise.allSettled([
      window.request('sessions.prompt', message),
      window.request('sessions.queue', message),
      window.request('sessions.setConfigOption', {
        sessionId: id,
        optionId: 'mode',
        value: 'plan',
      }),
    ])
    await withdraw(id)
  })
  await deleteElsewhere(started, routineId)
  expect(result).toMatchObject({ code: 'not_found' })
  const refused = { status: 'rejected', reason: { code: 'not_found' } }
  expect(sends).toMatchObject([refused, refused, refused])
  expect(host.host.sessions.has(sessionId)).toBe(false)
})

it('takes the access back from all sessions below the runs as well, also of a Bot', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  // Sessions of the user start with less than an agent does that nothing is set for.
  const settings = { ...CODEX.settings!, startModes: { codex: 'read-only' } }
  const options = { ...CODEX, settings, userDataPath }
  const first = await start(options)
  const { host, window } = first
  const folder = await realpath(await tempFolder('yuyu-kept-runs-other-'))
  const routineId = await createRoutine(window, FULL_ACCESS)
  const { run } = runsOf(first, routineId)
  const pinned = await run('pinned')
  await window.request('sessions.pin', { sessionId: pinned, pinned: true })
  const below = await startBelow(first, pinned, folder)
  const untouched = await run('untouched')
  // Both the run and its children stay, even with no pin.
  const left = await startBelow(first, untouched, folder)
  const { id: botId } = await window.request('bots.create', {
    name: 'Issues',
    handle: 'issues',
    agentId: 'codex',
    grants: [{ kind: 'project', hostId: null, path: host.project, level: 'full' }],
  })
  const botRoutineId = await createRoutine(window, {
    agentId: 'codex',
    allowSubsessions: true,
    botId,
    projectPath: host.project,
    scope: { level: 'commands', web: true },
    botFullAccess: true,
  })
  const ofBot = await runsOf(first, botRoutineId).run('pinned')
  await window.request('sessions.pin', { sessionId: ofBot, pinned: true })
  const belowBot = await startFrom(first, ofBot)

  const modes = async (window: TestPort, sessionIds: string[]) => {
    for (const sessionId of sessionIds) await window.open(sessionId)
    return sessionIds.map((sessionId) => modeOf(window, sessionId))
  }
  const stay = [pinned, ...Object.values(below), untouched, ...Object.values(left), ofBot, belowBot]
  expect(await modes(window, stay)).toEqual(stay.map(() => 'agent-full-access'))
  // What the user moved out of there, or left when they archived it, is still from there.
  await window.request('sessions.setTopLevel', { sessionId: below.byHand, topLevel: true })
  await window.request('sessions.archive', { sessionId: left.elsewhere, subSessions: false })
  await host.stop()

  const gate = path.join(folder, 'starts-now')
  const slow = { FAKE_AGENT_SET_CONFIG_MS: '300', FAKE_AGENT_NEW_SESSION_GATE: gate }
  const second = await start({ ...options, agentEnv: { ...options.agentEnv, ...slow } })
  // One is with its agent, one on its way there, one only starting, and the others only stored.
  await write(second.window, below.elsewhere, 'Go on')
  const sent = send(second.window, below.besides, 'Go on')
  await untilStatus(second.window, below.besides, 'running')
  const starting = second.host.host.sessions.startFromTool(pinned, LOOK_CLOSER)
  const neverStarts = expect(starting).rejects.toThrow('removed before it started')
  await deleteElsewhere(second, routineId)
  await deleteElsewhere(second, botRoutineId)
  await writeFile(gate, '')
  await neverStarts
  await sent
  await untilStatus(second.window, below.besides, 'ready')
  const lower = stay.map(() => 'read-only')
  expect(await modes(second.window, stay)).toEqual(lower)
  await second.host.stop()

  const third = await start(options)
  expect(await modes(third.window, stay)).toEqual(lower)
  for (const sessionId of stay) {
    if (sessionId !== left.elsewhere) await write(third.window, sessionId, 'Go on')
  }
  expect(await modes(third.window, stay)).toEqual(lower)
})

it('takes it back from those that wait for a sign-in as well', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const options = { ...CODEX, userDataPath }
  const first = await start(options)
  const routineId = await createRoutine(first.window, FULL_ACCESS)
  const pinned = await runsOf(first, routineId).run('pinned')
  await first.window.request('sessions.pin', { sessionId: pinned, pinned: true })
  const folder = await realpath(await tempFolder('yuyu-kept-runs-other-'))
  const below = await startFrom(first, pinned, folder)
  await first.host.stop()

  const marker = path.join(folder, 'signed-in')
  const signedOut = { FAKE_AGENT_AUTH: 'required', FAKE_AGENT_LOGIN_MARKER: marker }
  const second = await start({ ...options, agentEnv: { ...options.agentEnv, ...signedOut } })
  const { window } = second
  await send(window, below, 'Go on')
  await untilStatus(window, below, 'auth_required')
  const { id: unsent } = await window.request('sessions.create', {
    agentId: 'codex',
    projectPath: folder,
    parentId: below,
    options: { mode: 'agent-full-access' },
    prompt: [{ type: 'text', text: 'Look closer' }],
  })
  await untilStatus(window, unsent, 'auth_required')
  await deleteElsewhere(second, routineId)
  await writeFile(marker, '')
  for (const sessionId of [below, unsent]) {
    await window.request('sessions.retry', { sessionId })
    await untilAnswered(window, sessionId)
  }
  expect([below, unsent].map((sessionId) => modeOf(window, sessionId))).toEqual(['agent', 'agent'])
})

it('does not give it back once the turn of a Bot there ends', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const options = { ...CODEX, userDataPath }
  const first = await start(options)
  /** A run that stays, and a session below it. */
  const keptRun = async () => {
    const routineId = await createRoutine(first.window, FULL_ACCESS)
    const runId = await runsOf(first, routineId).run('pinned')
    await first.window.request('sessions.pin', { sessionId: runId, pinned: true })
    return { routineId, runId, below: await startFrom(first, runId) }
  }
  const over = await keptRun()
  const working = await keptRun()
  const beginning = await keptRun()
  await first.host.stop()

  const slow = { FAKE_AGENT_SET_CONFIG_MS: '300' }
  const second = await start({ ...options, agentEnv: { ...options.agentEnv, ...slow } })
  const { window } = second
  const { sessions, threads } = second.host.host
  const from = {
    sessionId: 'chat',
    title: 'Issues',
    report: false,
    bot: { id: 'issues', name: 'Issues', level: 'read' },
  } as const
  /** Begins a turn of a Bot that may only read, which goes on until it is stopped. */
  const begin = async (sessionId: string) => {
    await window.open(sessionId)
    await sessions.sendFromBot(sessionId, '/cancel', from)
    await untilStatus(window, sessionId, 'running')
    expect(modeOf(window, sessionId)).toBe('read-only')
  }
  const stop = async (sessionId: string) => {
    await window.request('sessions.cancel', { sessionId })
    await untilStatus(window, sessionId, 'ready')
  }
  const stored = async (sessionId: string) => {
    const thread = await threads!.head(sessionId)
    return thread?.session.config.find(({ category }) => category === 'mode')?.value
  }

  // The mode from before the turn is on its way back when the routine goes.
  await begin(over.below)
  await stop(over.below)
  await deleteElsewhere(second, over.routineId)
  await begin(working.below)
  await deleteElsewhere(second, working.routineId)
  await stop(working.below)
  // Once the run has the lower mode, that of the session below it is on its way.
  await write(window, beginning.below, 'Go on')
  const deleted = deleteElsewhere(second, beginning.routineId)
  await vi.waitFor(async () => expect(await stored(beginning.runId)).toBe('agent'), PATIENT)
  await begin(beginning.below)
  await deleted
  await stop(beginning.below)

  for (const { below } of [over, working, beginning]) {
    await vi.waitFor(() => expect(modeOf(window, below)).toBe('agent'), PATIENT)
    await vi.waitFor(async () => expect(await stored(below)).toBe('agent'), PATIENT)
  }
})

/** Deletes it as above, and returns what came of it. */
const tryDelete = (started: Started, routineId: string) =>
  deleteElsewhere(started, routineId).then(
    () => 'deleted',
    (error: Error) => error.message,
  )

/** A run that stays with a session below it, both closed, at an agent slow to take a setting. */
async function closedBelow() {
  const options = { ...CODEX, userDataPath: await tempFolder('yuyu-kept-runs-') }
  const first = await start(options)
  const routineId = await createRoutine(first.window, FULL_ACCESS)
  const runId = await runsOf(first, routineId).run('pinned')
  await first.window.request('sessions.pin', { sessionId: runId, pinned: true })
  const below = await startFrom(first, runId)
  await first.host.stop()

  const slow = { FAKE_AGENT_SET_CONFIG_MS: '500' }
  const second = await start({ ...options, agentEnv: { ...options.agentEnv, ...slow } })
  const { host, window } = second
  await window.open(below)
  expect(modeOf(window, below)).toBe('agent-full-access')
  const internals = host.host.sessions as unknown as {
    narrowMode(record: SessionRecord): Promise<void>
    setConfigOptionInternal(
      sessionId: string,
      optionId: string,
      value: string,
      options: object,
    ): Promise<void>
    flushed(live: { id: string }): Promise<void>
    revive(id: string): Promise<object>
    attachClosed(live: object): Promise<AgentConnection>
    live: Map<string, { connection: AgentConnection | null }>
    release(live: object, why: string): void
    releasing: Map<string, Promise<void>>
  }
  /** Has `during` happen while the lower mode of the session below is being stored. */
  const whileStoring = (during: () => Promise<void>) => {
    const flushed = internals.flushed.bind(host.host.sessions)
    let once = false
    vi.spyOn(internals, 'flushed').mockImplementation(async (live) => {
      await flushed(live)
      if (live.id !== below || once) return
      once = true
      await during()
    })
  }
  /** Sends the session below a message of a Bot that may only read. */
  const sendFromBot = (text: string) =>
    host.host.sessions.sendFromBot(below, text, {
      sessionId: 'chat',
      title: 'Issues',
      report: false,
      bot: { id: 'issues', name: 'Issues', level: 'read' },
    })
  /** Waits until the session below has `mode`, shown and stored. */
  const untilMode = async (mode: string) => {
    await vi.waitFor(() => expect(modeOf(window, below)).toBe(mode), PATIENT)
    await vi.waitFor(async () => {
      const thread = await host.host.threads!.head(below)
      expect(thread?.session.config.find(({ category }) => category === 'mode')?.value).toBe(mode)
    }, PATIENT)
  }
  return { second, window, routineId, below, internals, whileStoring, sendFromBot, untilMode }
}

it.each([
  ['the agent starts for another change', false],
  ['the agent takes another change', true],
])('leaves a lower mode the user picks while %s', async (_when, started) => {
  const { second, window, routineId, below, internals, untilMode } = await closedBelow()
  const set = (optionId: string, value: string) =>
    window.request('sessions.setConfigOption', { sessionId: below, optionId, value })
  // #10157 defers non-mode changes on closed sessions until the next message; open first when
  // testing a live agent taking a thought-level change, and use a mode change to start a closed one.
  if (started) await write(window, below, 'Go on')
  const narrowing = vi.spyOn(internals, 'narrowMode')
  const other = started ? set('thought_level', 'high') : set('mode', 'agent-full-access')
  const deleted = deleteElsewhere(second, routineId)
  await vi.waitFor(
    () => expect(narrowing.mock.calls.map(([record]) => record.id)).toContain(below),
    PATIENT,
  )
  // It first looks up the mode the user's own sessions start in.
  await second.host.host.agents.defaultMode('codex', second.host.project)
  if (started) {
    await untilStatus(window, below, 'ready')
    // By then it waits for that change, which the agent takes its time for.
    await new Promise((resolve) => setImmediate(resolve))
  }
  await Promise.all([other, set('mode', 'read-only'), deleted])
  await untilMode('read-only')
  // The agent answers with all it has set, its mode too.
  await set('thought_level', 'low')
  await untilMode('read-only')
})

it('does not give it back once a turn of a Bot that came in meanwhile failed at once', async () => {
  const kept = await closedBelow()
  const { second, window, routineId, below, internals } = kept
  await write(window, below, 'Go on')
  const setting = vi.spyOn(internals, 'setConfigOptionInternal')
  const modes = () =>
    setting.mock.calls.flatMap(([id, option, mode]) =>
      id === below && option === 'mode' ? [mode] : [],
    )
  const untilSet = (count: number) =>
    vi.waitFor(() => expect(modes()).toHaveLength(count), { ...PATIENT, interval: 10 })
  // A Bot may take its lower mode while the run is stored. Its prompt and the
  // subsequent restore can only happen once the removal finishes.
  const prompt = vi.spyOn(internals.live.get(below)!.connection!, 'prompt')
  kept.whileStoring(async () => {
    await untilSet(2)
    expect(prompt).not.toHaveBeenCalled()
  })
  const deleted = tryDelete(second, routineId)
  await untilSet(1)
  await kept.sendFromBot('/error')
  const outcome = await deleted
  await untilSet(3)
  expect(prompt).toHaveBeenCalledOnce()
  await kept.untilMode('agent')
  expect(modes()).toEqual(['agent', 'read-only', 'agent'])
  expect(outcome).toBe('deleted')
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
})

it('does not give it back once the turn of a Bot ends while that is stored', async () => {
  const { second, window, routineId, below, whileStoring, sendFromBot, untilMode } =
    await closedBelow()
  await sendFromBot('/cancel')
  await untilStatus(window, below, 'running')
  expect(modeOf(window, below)).toBe('read-only')
  whileStoring(async () => {
    await window.request('sessions.cancel', { sessionId: below })
    await untilStatus(window, below, 'ready')
  })
  const outcome = await tryDelete(second, routineId)
  await untilMode('agent')
  expect(outcome).toBe('deleted')
})

const releaseTimings = [
  'while it waits for another change',
  'while its agent takes the lower mode',
  'before its stored thread is read',
] as const

it.each(releaseTimings)('takes it back from one that comes back after it was let go %s', (when) =>
  checkReleasedSession(when, false),
)
it.each(releaseTimings)('checks user sends after a release %s', (when) =>
  checkReleasedSession(when, true),
)

async function checkReleasedSession(when: (typeof releaseTimings)[number], withSend: boolean) {
  const { second, window, routineId, below, internals, untilMode } = await closedBelow()
  const threads = second.host.host.threads!
  const set = (optionId: string, value: string) =>
    window.request('sessions.setConfigOption', { sessionId: below, optionId, value })
  await write(window, below, 'Go on')
  const connection = internals.live.get(below)!.connection!
  const resume = connection.resumeSession.bind(connection)
  const resuming = vi.spyOn(connection, 'resumeSession').mockImplementation(async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    return resume(...args)
  })
  const letGo = () => {
    internals.release(internals.live.get(below)!, 'test')
    return internals.releasing.get(below)
  }
  const ends = () => window.entries(below).filter(({ kind }) => kind === 'turn_end').length
  const before = ends()
  const reconnecting: Promise<unknown>[] = []
  let sending: Promise<unknown> | undefined
  const reconnect = () => {
    // An internal reconnect can overlap the check. A user send waits for it.
    if (withSend) {
      sending = send(window, below, 'Go on').then(
        () => 'accepted',
        (error: unknown) => error,
      )
    }
    return internals.revive(below).then((live) => internals.attachClosed(live))
  }
  const narrowing = vi.spyOn(internals, 'narrowMode')
  const narrows = () => narrowing.mock.calls.some(([record]) => record.id === below)
  const head = threads.head.bind(threads)
  vi.spyOn(threads, 'head').mockImplementation(async (sessionId) => {
    const stored = await head(sessionId)
    if (sessionId === below && narrows() && reconnecting.length === 0) {
      reconnecting.push(reconnect())
      await vi.waitFor(() => expect(resuming).toHaveBeenCalled(), PATIENT)
    }
    return stored
  })

  if (when === 'before its stored thread is read') await letGo()
  // Its answer may come once the session is gone.
  const effort = when === 'while it waits for another change' && set('thought_level', 'high')
  const setting = vi.spyOn(internals, 'setConfigOptionInternal')
  const deleted = tryDelete(second, routineId)
  if (effort) {
    await vi.waitFor(() => expect(narrows()).toBe(true), PATIENT)
    await second.host.host.agents.defaultMode('codex', second.host.project)
    await new Promise((resolve) => setImmediate(resolve))
    void letGo()
    reconnecting.push(
      reconnect(),
      effort.catch(() => {}),
    )
  } else if (when === 'while its agent takes the lower mode') {
    const lowers = [below, 'mode', 'agent', expect.anything()] as const
    await vi.waitFor(() => expect(setting).toHaveBeenCalledWith(...lowers), PATIENT)
    await letGo()
  }
  const outcome = await deleted
  await Promise.all(reconnecting)
  await window.open(below)
  if (withSend) {
    expect(sending).toBeDefined()
    if (outcome === 'deleted') {
      expect(await sending).toBe('accepted')
      await until(window, () => ends() > before)
      await untilStatus(window, below, 'ready')
    } else {
      expect(await sending).toMatchObject({ code: 'busy' })
      expect(ends()).toBe(before)
    }
  }
  expect(resuming).toHaveBeenCalledOnce()
  // Where that failed, the next try takes it back.
  await deleteElsewhere(second, routineId)
  await untilMode('agent')
  if (!withSend) {
    await send(window, below, 'Go on')
    await until(window, () => ends() > before)
    await untilStatus(window, below, 'ready')
  }
  await set('thought_level', 'low')
  await untilMode('agent')
  expect(outcome).toMatch(/^deleted$|is not stored yet$/)
  if (withSend && outcome !== 'deleted') expect(ends()).toBe(before)
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
}

it('keeps a running Grok plan started with ordinary access', async () => {
  const started = await start({
    settings: { ...SETTINGS, agents: { grok: { enabled: true } } },
    fakeAs: ['grok'],
    agentEnv: { FAKE_AGENT_EXTRA_MODES: 'default' },
  })
  const { window, host } = started
  const routineId = await createRoutine(window, { agentId: 'grok', permissionMode: 'ask' })
  const sessionId = await runsOf(started, routineId).run('finished')
  await window.open(sessionId)
  expect(modeOf(window, sessionId)).toBe('default')
  await window.request('sessions.setConfigOption', { sessionId, optionId: 'mode', value: 'plan' })
  await until(window, () => modeOf(window, sessionId) === 'plan')
  await send(window, sessionId, '/cancel')
  await untilStatus(window, sessionId, 'running')
  await deleteElsewhere(started, routineId)
  expect(host.host.sessions.summary(sessionId)).toMatchObject({
    origin: 'user',
    routine: null,
    status: 'running',
  })
  expect(modeOf(window, sessionId)).toBe('plan')
  await window.request('sessions.cancel', { sessionId })
  await untilStatus(window, sessionId, 'ready')
})

it('does not give it back once a plan of Grok ends', async () => {
  const started = await start({
    settings: { ...SETTINGS, agents: { grok: { enabled: true } } },
    fakeAs: ['grok'],
    agentEnv: { FAKE_AGENT_EXTRA_MODES: 'default' },
  })
  const { window } = started
  const routineId = await createRoutine(window, { ...FULL_ACCESS, agentId: 'grok' })
  const sessionId = await runsOf(started, routineId).run('pinned')
  await window.request('sessions.pin', { sessionId, pinned: true })
  await window.open(sessionId)
  expect(modeOf(window, sessionId)).toBe('bypassPermissions')
  await window.request('sessions.setConfigOption', { sessionId, optionId: 'mode', value: 'plan' })
  await until(window, () => modeOf(window, sessionId) === 'plan')
  await deleteElsewhere(started, routineId)
  await write(window, sessionId, 'Go on')
  expect(modeOf(window, sessionId)).toBe('plan')
  // This one has the agent leave its mode on its own.
  await write(window, sessionId, '/all-updates')
  expect(modeOf(window, sessionId)).toBe('default')
})

it('has the lower access on disk before the routine goes', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const options = { ...CODEX, userDataPath }
  const first = await start(options)
  const routineId = await createRoutine(first.window, FULL_ACCESS)
  const pinned = await runsOf(first, routineId).run('pinned')
  await first.window.request('sessions.pin', { sessionId: pinned, pinned: true })
  const below = await startFrom(first, pinned)
  await first.host.stop()

  // Threads are stored some time after they change, which this host does not live to see.
  const second = await start({ ...options, sessionTimings: { checkpointMs: 3_600_000 } })
  for (const sessionId of [pinned, below]) await write(second.window, sessionId, 'Go on')
  // The resumed run may already be read-only. Removing the routine must never widen it.
  const current = modeOf(second.window, pinned)
  expect(['read-only', 'agent', 'agent-full-access']).toContain(current)
  expect(modeOf(second.window, below)).toBe('agent-full-access')
  const expected = current === 'read-only' ? 'read-only' : 'agent'
  await deleteElsewhere(second, routineId)
  const left = await tempFolder('yuyu-kept-runs-crash-')
  await cp(userDataPath, left, { recursive: true, filter: (file) => !file.endsWith('.tmp') })

  const { window } = await start({ ...options, userDataPath: left })
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
  for (const sessionId of [pinned, below]) {
    await window.open(sessionId)
    expect(modeOf(window, sessionId)).toBe(sessionId === pinned ? expected : 'agent')
  }
})

it('keeps the routine while that could not be stored', async () => {
  const started = await start(CODEX)
  const { host, window } = started
  const threads = host.host.threads!
  const routineId = await createRoutine(window, FULL_ACCESS)
  const sessionId = await runsOf(started, routineId).run('pinned')
  await window.request('sessions.pin', { sessionId, pinned: true })
  const routines = async () => (await window.request('routines.list', undefined)).routines.length

  const failing = vi.spyOn(threads, 'write').mockRejectedValue(new Error('No room'))
  await expect(deleteElsewhere(started, routineId)).rejects.toThrow('is not stored yet')
  expect(await routines()).toBe(1)
  failing.mockRestore()
  await vi.waitFor(() => deleteElsewhere(started, routineId), PATIENT)
  expect(await routines()).toBe(0)
  const stored = await threads.head(sessionId)
  expect(stored?.session.config.find(({ category }) => category === 'mode')?.value).toBe('agent')
})

it('leaves a session it made one of the user when the routine is deleted here after all', async () => {
  const started = await start({})
  const { host, window } = started
  const routineId = await createRoutine(window)
  const { run, kept } = runsOf(started, routineId)
  const sessionId = await run('pinned')
  await window.request('sessions.pin', { sessionId, pinned: true })
  vi.spyOn(host.host.sessions, 'flushIndex').mockResolvedValueOnce(false)
  await expect(deleteElsewhere(started, routineId)).rejects.toThrow('could not be saved')
  expect((await window.request('routines.list', undefined)).routines).toHaveLength(1)

  await window.request('sessions.pin', { sessionId, pinned: false })
  await window.request('routines.delete', { routineId })
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
  expect(kept()).toEqual(['pinned'])
})

it('keeps the history and session of a damaged routine across startup and recovery', async () => {
  const userDataPath = await tempFolder('routine-history-')
  const first = await start({ userDataPath })
  const good = await createRoutine(first.window)
  const id = await createRoutine(first.window, { name: 'Unread' })
  const sessionId = await runsOf(first, id).run('previous')
  await first.host.stop()
  const file = path.join(userDataPath, 'state', 'routines.json')
  const original = await readFile(file, 'utf8')
  const saved = JSON.parse(original) as { routines: { id: string; prompt: string }[] }
  for (const item of saved.routines) if (item.id === id) item.prompt = ''
  await writeFile(file, JSON.stringify(saved))
  const next = await start({ userDataPath })
  const list = await next.window.request('routines.list', undefined)
  expect(list.routines.map((item) => item.id)).toEqual([good])
  expect(next.host.host.sessions.has(sessionId)).toBe(true)
  await next.host.stop()
  await writeFile(file, original)
  const restored = await start({ userDataPath })
  const page = await restored.window.request('routines.runs', { routineId: id })
  expect(page.runs).toMatchObject([{ sessionId, session: { id: sessionId } }])
})
