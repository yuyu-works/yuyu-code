import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { RoutineDraft } from '@shared/routines'
import { tempFolder } from '../testing/temp'
import { startTestHost, type TestHost } from '../testing/harness'

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

const prompt = [{ type: 'text' as const, text: 'Fix the login' }]

it('starts one session for a start sent again, as when its answer was lost', async () => {
  const host = await startTestHost()
  hosts.push(host)
  const window = host.connect()
  const start = { agentId: 'fake-agent', projectPath: host.project, prompt } as const
  const sessions = () => window.request('sessions.list', {})

  // Again while the first is still starting, then from a window opened since.
  const [first, again] = await Promise.all([
    window.request('sessions.create', { ...start, requestId: 'm1' }),
    window.request('sessions.create', { ...start, requestId: 'm1' }),
  ])
  expect(again.id).toBe(first.id)
  const late = await host.connect().request('sessions.create', { ...start, requestId: 'm1' })
  expect(late.id).toBe(first.id)
  expect(await sessions()).toHaveLength(1)
  await window.open(first.id)
  await window.untilStatus(first.id, 'ready')
  const { entries } = await window.request('sessions.snapshot', { sessionId: first.id })
  expect(entries.filter((entry) => entry.kind === 'user')).toHaveLength(1)

  // The same words as another message are another start.
  const other = await window.request('sessions.create', { ...start, requestId: 'm2' })
  expect(other.id).not.toBe(first.id)
  expect(await sessions()).toHaveLength(2)
})

it('tries again after a start that failed', async () => {
  const host = await startTestHost()
  hosts.push(host)
  const window = host.connect()
  const projectPath = join(host.project, 'later')
  const start = { agentId: 'fake-agent', projectPath, prompt, requestId: 'm1' } as const
  await expect(window.request('sessions.create', start)).rejects.toThrow()
  await mkdir(projectPath)
  const session = await window.request('sessions.create', start)
  expect(await window.request('sessions.list', {})).toMatchObject([{ id: session.id }])
})

const routine: RoutineDraft = {
  name: 'Weekly check',
  prompt: 'Check the build',
  agentId: 'codex',
  projectPath: null,
  options: [],
  trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
  scope: { level: 'read', web: false },
  timeLimitMinutes: 30,
  keptRunSessions: 10,
  enabled: false,
}

it('creates one routine for concurrent requests and returns its current state on retry', async () => {
  const host = await startTestHost()
  hosts.push(host)
  const window = host.connect()
  const other = host.connect()
  const draft = { ...routine, requestId: 'same' }
  const [first, second] = await Promise.all([
    window.request('routines.create', draft),
    other.request('routines.create', draft),
  ])
  expect(second.id).toBe(first.id)
  const changes = { name: 'Renamed' }
  await window.request('routines.update', { routineId: first.id, changes })
  expect(await other.request('routines.create', draft)).toMatchObject({ id: first.id, ...changes })
  expect((await window.request('routines.list', undefined)).routines).toHaveLength(1)
})

it('replays a routine creation after restart without storing the request id in the routine', async () => {
  const userDataPath = await tempFolder('yuyu-routine-retry-')
  const host = await startTestHost({ userDataPath })
  hosts.push(host)
  const draft = { ...routine, requestId: 'lost-reply' }
  const first = await host.connect().request('routines.create', draft)
  expect(first).not.toHaveProperty('requestId')
  await host.stop()
  const stored = await readFile(join(userDataPath, 'state', 'routines.json'), 'utf8')
  expect(stored).toContain(first.id)
  expect(stored).not.toContain('requestId')

  const next = await startTestHost({ userDataPath })
  hosts.push(next)
  const window = next.connect()
  expect((await window.request('routines.create', draft)).id).toBe(first.id)
  expect((await window.request('routines.list', undefined)).routines).toHaveLength(1)
})

it('allows the same request id after a refused or deleted routine creation', async () => {
  const host = await startTestHost()
  hosts.push(host)
  const window = host.connect()
  const draft = { ...routine, requestId: 'again' }
  await expect(
    window.request('routines.create', {
      ...draft,
      trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2001-01-01T09:00' } },
    }),
  ).rejects.toMatchObject({ code: 'invalid_params' })
  const first = await window.request('routines.create', draft)
  await window.request('routines.delete', { routineId: first.id })
  const next = await window.request('routines.create', draft)
  expect(next.id).not.toBe(first.id)
  expect((await window.request('routines.create', draft)).id).toBe(next.id)
  expect((await window.request('routines.list', undefined)).routines).toHaveLength(1)
})

it('creates separate routines for two requests without a request id', async () => {
  const host = await startTestHost()
  hosts.push(host)
  const window = host.connect()
  const first = await window.request('routines.create', routine)
  const next = await window.request('routines.create', routine)
  expect(next.id).not.toBe(first.id)
  expect((await window.request('routines.list', undefined)).routines).toHaveLength(2)
})
