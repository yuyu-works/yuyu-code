// A project that gets another folder, over two runs of the host: new work is held while old work
// ends, the host stops itself, and the next one has everything at the new folder.

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { HostToMain } from '@shared/host-control'
import { afterEach, expect, it, vi } from 'vitest'
import { DATABASES } from '../project-move/rows'
import { FakeAppServer, FakeRpcError, turn } from '../testing/fake-app-server'
import { startTestHost, type TestHost, type TestHostOptions } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

async function start(options: TestHostOptions = {}) {
  let exited = false
  const host = await startTestHost({
    onTerminalCall: () => ({ error: { code: 'unavailable', message: 'No terminal host' } }),
    onExit: () => (exited = true),
    ...options,
  })
  hosts.push(host)
  return { host, window: host.connect(), exited: () => exited }
}

const text = (value: string) => [{ type: 'text' as const, text: value }]

async function moveWithSession(agentEnv?: TestHostOptions['agentEnv']) {
  const first = await start()
  const { window, host } = first
  const { path: from } = await window.request('projects.add', { path: host.project })
  const { id } = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: from,
  })
  await window.open(id)
  await window.untilStatus(id, 'ready')
  await window.request('sessions.prompt', { sessionId: id, content: text('hello') })
  await window.until(() => window.summary(id)?.status === 'ready')
  await window.request('sessions.prompt', { sessionId: id, content: text('/permission') })
  await window.until(() => window.summary(id)?.permissionCount === 1)

  const to = path.join(path.dirname(from), 'renamed')
  await rename(from, to)
  const check = await window.request('projects.checkFolder', { path: from, to })
  expect(check).toMatchObject({ to, refusal: null, counts: { sessions: 1 } })

  const change = await window.request('projects.changeFolder', { path: from, to })
  expect(change.current).toMatchObject({
    phase: 'waiting',
    waitingFor: [{ kind: 'session', id }],
  })
  await expect(
    window.request('sessions.create', { agentId: 'fake-agent', projectPath: from }),
  ).rejects.toMatchObject({ code: 'busy' })
  await expect(
    window.request('sessions.prompt', { sessionId: id, content: text('more') }),
  ).rejects.toMatchObject({ code: 'busy' })

  await window.request('sessions.cancel', { sessionId: id })
  await vi.waitFor(() => expect(first.exited()).toBe(true), { timeout: 20_000 })
  expect(host.sent.some((message) => message.type === 'host:renewing')).toBe(true)
  expect(host.sent).toContainEqual({ type: 'host:renewing', folderMoveId: change.current?.id })

  await mkdir(from, { recursive: true })
  const second = await start({ userDataPath: host.dir, projectDir: to, agentEnv })
  return { ...second, id, from, to, change }
}

it('waits, moves everything and goes on with the session in the new folder', async () => {
  const { window, host, id, from, to, change } = await moveWithSession()
  expect(await window.request('projects.folderChange', undefined)).toEqual({
    current: null,
    last: { id: change.current?.id, path: from, to, ok: true },
  })
  const projects = await window.request('projects.list', undefined)
  expect(projects).toMatchObject([{ path: to, name: 'renamed' }])
  const move = { id: change.current?.id, from, to, at: expect.any(Number) }
  expect(host.sent).toContainEqual({ type: 'host:project-moves', moves: [move] })
  expect((await window.request('projects.noProject', undefined)).folderMoves).toEqual([move])

  const sessions = await window.request('sessions.list', {})
  expect(sessions.find((session) => session.id === id)?.projectPath).toBe(to)
  await window.open(id)
  await window.request('sessions.prompt', { sessionId: id, content: text('again') })
  await window.until(() => window.summary(id)?.status === 'ready')
  expect(await readdir(from)).toEqual([])

  // A new database here that holds a project's folder belongs in `project-move/rows.ts`.
  const databases = (await readdir(path.join(host.dir, 'state'))).filter((n) => n.endsWith('.db'))
  expect(databases).toEqual(expect.arrayContaining(['threads.db', 'usage.db']))
  // The search index has no folder in it.
  const others = databases.filter((name) => !name.startsWith('search-'))
  expect(others.filter((name) => !DATABASES.includes(name))).toEqual([])
})

it('starts a new agent session where the agent has no history at the new folder', async () => {
  const { window, host, id, to } = await moveWithSession({ FAKE_AGENT_RESUME_UNKNOWN: 'fail' })
  await window.open(id)
  await window.request('sessions.prompt', { sessionId: id, content: text('again') })
  await window.until(() => window.summary(id)?.status === 'ready')
  expect(window.summary(id)).toMatchObject({ projectPath: to, status: 'ready' })
  const log = (await host.host.collectDiagnostics()).log.map((entry) => entry.message)
  expect(log.some((line) => line.includes('renewed with carried context'))).toBe(true)
})

it('keeps the agent session after an unclear refusal until the user goes on without it', async () => {
  const { window, id } = await moveWithSession({ FAKE_AGENT_RESUME_UNKNOWN: 'refuse' })
  const { session } = await window.open(id)
  await window.request('sessions.prompt', { sessionId: id, content: text('again') })
  await window.until(() => window.summary(id)?.status === 'failed')
  const failed = (await window.open(id)).session
  expect(failed.error).toMatchObject({ canStartOver: true })
  expect(failed.acpSessionId).toBe(session.acpSessionId)

  await window.request('sessions.retry', { sessionId: id, startOver: true })
  await window.until(() => window.summary(id)?.status === 'ready')
  const renewed = (await window.open(id)).session
  expect(renewed.error).toBeNull()
  expect(renewed.acpSessionId).not.toBe(session.acpSessionId)
})

async function reportingRun(queueFollowUp = false) {
  const turns: { threadId: string; turnId: string }[] = []
  const server = new FakeAppServer().on('turn/start', ({ threadId }, self) => {
    const turnId = self.nextTurnId()
    turns.push({ threadId: String(threadId), turnId })
    return { turn: turn(turnId) }
  })
  const { host, window, exited } = await start({ fakeAppServer: server })
  const { sessions, routines } = host.host
  const activeTurn = (sessionId: string, count = 1) =>
    vi.waitFor(
      () => {
        const thread = sessions.summary(sessionId).acpSessionId
        const started = turns.filter(({ threadId }) => threadId === thread)
        expect(started).toHaveLength(count)
        return started.at(-1)!
      },
      { timeout: 10_000 },
    )
  const finish = ({ threadId, turnId }: (typeof turns)[number], reply: string) => {
    const item = { type: 'agentMessage', id: `reply-${turnId}`, text: reply }
    server.notify('item/completed', { threadId, turnId, item })
    server.notify('turn/completed', { threadId, turn: turn(turnId, 'completed') })
  }

  const { path: from } = await window.request('projects.add', { path: host.project })
  const to = path.join(path.dirname(from), 'renamed')
  const other = path.join(path.dirname(from), 'other')
  await mkdir(to)
  await mkdir(other)
  await window.request('projects.add', { path: other })
  const { id: routineId } = await window.request('routines.create', {
    name: 'Triage',
    prompt: 'Check the queue',
    agentId: 'codex',
    projectPath: other,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 60,
    keptRunSessions: 10,
    allowSubsessions: true,
  })
  const { id: runId } = await window.request('routines.runNow', { routineId })
  const run = () => routines.activeRuns().find((live) => live.runId === runId)
  await window.until(() => run()?.sessionId != null)
  const parent = run()!.sessionId!
  const first = await activeTurn(parent)
  const child = await sessions.startFromTool(parent, {
    prompt: 'Inspect one issue',
    title: 'Issue',
    options: {},
    report: true,
  })
  const work = await activeTurn(child)
  if (queueFollowUp) {
    server.on('turn/steer', () => {
      throw new FakeRpcError(-32600, 'no active turn to steer')
    })
    const next = await sessions.sendFromTool(
      child,
      'Check the next issue',
      { sessionId: parent, title: 'Triage' },
      false,
    )
    expect(next.delivered).toBe('queued')
  }
  finish(first, 'Waiting for the issue.')
  await window.until(() => routines.waitingForChildren(parent))
  return {
    window,
    host,
    exited,
    from,
    to,
    runId,
    routineId,
    parent,
    child,
    work,
    finish,
    activeTurn,
  }
}

it('releases a folder change that would block a queued child turn owed to a routine', async () => {
  const { window, host, exited, from, to, work, parent, child, finish, activeTurn } =
    await reportingRun(true)
  const change = await window.request('projects.changeFolder', { path: from, to })
  expect(change.current?.phase).toBe('waiting')
  finish(work, 'First issue checked.')
  // The first report wakes the parent. It must finish that turn before it waits again.
  const summary = await activeTurn(parent, 2)
  expect(host.host.sessions.hasOpenRoutineChildSessions(parent, 'held')).toBe(true)
  finish(summary, 'Waiting for the next issue.')
  await activeTurn(child, 2)
  expect(await window.request('projects.folderChange', undefined)).toMatchObject({
    current: null,
    last: { id: change.current?.id, ok: false, error: expect.any(String) },
  })
  expect(exited()).toBe(false)
  expect(host.sent.some((message) => message.type === 'host:renewing')).toBe(false)
})

it('lets a waiting routine finish its child report before changing another folder', async () => {
  const { window, host, exited, from, to, runId, routineId, parent, work, finish, activeTurn } =
    await reportingRun()
  const change = await window.request('projects.changeFolder', { path: from, to })
  expect(change.current?.phase).toBe('waiting')
  expect(change.current?.waitingFor).toContainEqual(
    expect.objectContaining({ kind: 'routine', id: runId }),
  )
  await expect(window.request('routines.runNow', { routineId })).rejects.toMatchObject({
    code: 'busy',
  })
  await expect(
    window.request('sessions.prompt', { sessionId: parent, content: text('New work') }),
  ).rejects.toMatchObject({ code: 'busy' })
  finish(work, 'Checked.')
  const summary = await activeTurn(parent, 2)
  expect((await window.request('projects.folderChange', undefined)).current?.phase).toBe('waiting')
  finish(summary, 'All clear.')
  await vi.waitFor(() => expect(exited()).toBe(true), { timeout: 20_000 })
  expect(window.events).toContainEqual({
    type: 'routine.run',
    run: expect.objectContaining({ id: runId, status: 'succeeded', output: 'All clear.' }),
  })
  expect(host.sent.filter((message) => message.type === 'host:renewing')).toEqual([
    { type: 'host:renewing', folderMoveId: change.current?.id },
  ])
})

it('lets work start again once the change is cancelled', async () => {
  const { window, host, exited } = await start()
  const { path: from } = await window.request('projects.add', { path: host.project })
  const { id } = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: from,
  })
  await window.open(id)
  await window.untilStatus(id, 'ready')
  await window.request('sessions.prompt', { sessionId: id, content: text('/permission') })
  await window.until(() => window.summary(id)?.permissionCount === 1)
  const to = path.join(path.dirname(from), 'other')
  await mkdir(to)
  await window.request('projects.changeFolder', { path: from, to })
  expect(await window.request('projects.cancelFolderChange', undefined)).toEqual({
    cancelled: true,
  })
  await window.request('sessions.create', { agentId: 'fake-agent', projectPath: from })
  expect(exited()).toBe(false)
  expect((await window.request('projects.list', undefined))[0]?.path).toBe(from)
})

it('answers before it stops when nothing runs', async () => {
  const first = await start()
  const { window, host } = first
  const { path: from } = await window.request('projects.add', { path: host.project })
  const to = path.join(path.dirname(from), 'other')
  await mkdir(to)
  const change = await window.request('projects.changeFolder', { path: from, to })
  expect(change.current).toMatchObject({ path: from, to, phase: 'moving', waitingFor: [] })
  expect(first.exited()).toBe(false)
  await vi.waitFor(() => expect(first.exited()).toBe(true), { timeout: 20_000 })
  const second = await start({ userDataPath: host.dir, projectDir: to })
  expect(await second.window.request('projects.folderChange', undefined)).toEqual({
    current: null,
    last: { id: change.current?.id, path: from, to, ok: true },
  })
})

it('names the file that keeps it from starting, and starts once that can be put back', async () => {
  const dir = await tempFolder('kettu-stuck-')
  const state = path.join(dir, 'state')
  const file = path.join(state, 'kept.json')
  const work = path.join(state, 'project-move')
  await mkdir(path.join(work, 'old'), { recursive: true })
  await writeFile(path.join(work, 'old', '0'), 'as it was')
  const op = { kind: 'write', file, staged: `${file}.kettu-move`, backup: path.join('old', '0') }
  await writeFile(path.join(work, 'undo.json'), JSON.stringify({ version: 1, id: 'x', ops: [op] }))
  // A folder in its place refuses the file on every system.
  await mkdir(path.join(file, 'in the way'), { recursive: true })

  const sent: HostToMain[] = []
  const again = { userDataPath: dir }
  await expect(start({ ...again, onSent: (message) => sent.push(message) })).rejects.toThrow(file)
  expect(sent).toContainEqual({ type: 'host:stuck', message: expect.stringContaining(file) })
  expect(sent.some((message) => message.type === 'host:ready')).toBe(false)

  await rm(file, { recursive: true })
  await start(again)
  expect(await readFile(file, 'utf8')).toBe('as it was')
})

it('starts with an empty list when the one of earlier changes is damaged', async () => {
  const dir = await tempFolder('kettu-damaged-')
  const state = path.join(dir, 'state')
  await mkdir(state, { recursive: true })
  await writeFile(path.join(state, 'project-moves.json'), '')
  const { window } = await start({ userDataPath: dir })
  expect((await window.request('projects.noProject', undefined)).folderMoves ?? []).toEqual([])
  const names = await readdir(state)
  expect(names.filter((name) => name.startsWith('project-moves.json.corrupt-'))).toHaveLength(1)
})
