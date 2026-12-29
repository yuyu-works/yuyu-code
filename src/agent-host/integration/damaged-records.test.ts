// A session or a job of a Bot that did not read is not one that was deleted: the rest is listed,
// the file is kept as it was, the user is told once, and nothing of it is cleaned up.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { startTestHost, type TestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 30_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

async function start(userDataPath: string): Promise<TestHost> {
  const host = await startTestHost({ userDataPath })
  hosts.push(host)
  return host
}

const copiesIn = async (dir: string) =>
  (await readdir(path.join(dir, 'state'))).filter((name) => name.includes('.corrupt-'))

/** A data folder with three sessions, each with an open inbox item, whose host has stopped. */
async function threeSessions(): Promise<{ dir: string; file: string; ids: string[] }> {
  const dir = await tempFolder('yuyu-damaged-')
  const host = await start(dir)
  const window = host.connect()
  const ids: string[] = []
  for (const name of ['alpha', 'beta', 'gamma']) {
    const { id } = await window.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')
    const content = [{ type: 'text' as const, text: `needle-${name}` }]
    await window.request('sessions.prompt', { sessionId: id, content })
    await window.untilStatus(id, 'ready')
    host.host.agentInbox.add({
      sessionId: id,
      kind: 'hand_off',
      title: `Look at ${name}`,
      taskTitle: name,
    })
    ids.push(id)
  }
  await host.stop()
  return { dir, file: path.join(dir, 'state', 'sessions.json'), ids }
}

const listed = async (host: TestHost) =>
  (await host.connect().request('sessions.list', {})).map((session) => session.id).sort()

const inbox = async (host: TestHost) =>
  (await host.connect().request('agentInbox.list', { status: 'open' })).items
    .map((item) => item.sessionId)
    .sort()

const told = (host: TestHost) => host.connect().request('host.takeDamagedRecords', undefined)
const unreadable = (host: TestHost, seen?: string[]) =>
  host.connect().request('sessions.unreadable', seen ? { seen } : {})

it('lists the sessions beside a damaged one and cleans nothing of it up', async () => {
  const { dir, file, ids } = await threeSessions()
  const [first, damaged, last] = ids as [string, string, string]
  const saved = JSON.parse(await readFile(file, 'utf8')) as { sessions: { id: string }[] }
  const text = JSON.stringify({
    ...saved,
    sessions: saved.sessions.map((s) => (s.id === damaged ? { ...s, agentId: 7 } : s)),
  })
  await writeFile(file, text)
  // Nothing in the list refers to this prompt prefix any more, but the damaged session may.
  const prefix = path.join(dir, 'state', 'prompt-prefixes', `${'a'.repeat(64)}.json`)
  await mkdir(path.dirname(prefix), { recursive: true })
  await writeFile(prefix, '{}')

  const host = await start(dir)
  expect(await listed(host)).toEqual([first, last].sort())
  const [copy] = await copiesIn(dir)
  const backup = path.join(dir, 'state', copy!)
  expect(await readFile(backup, 'utf8')).toBe(text)
  expect(await told(host)).toEqual([])
  const notices = await unreadable(host)
  expect(notices).toMatchObject([{ kind: 'sessions', entries: 1, copy: backup }])
  expect(
    await unreadable(
      host,
      notices.map(({ id }) => id),
    ),
  ).toEqual([])
  expect(await inbox(host)).toEqual([...ids].sort())
  // Whoever goes on to it from there is told why it does not open, not that it is gone.
  const window = host.connect()
  const why = { code: 'not_found', message: "The session's record could not be read" }
  // Another computer goes by the reason rather than by the text.
  const data = { reason: 'record_damaged' }
  for (const method of ['sessions.summary', 'sessions.open', 'sessions.toolInspect'] as const) {
    const answer = window.request(method, { sessionId: damaged })
    await expect(answer).rejects.toMatchObject({ ...why, data })
  }
  const gone = await window.request('sessions.summary', { sessionId: 'deleted' })
  expect(gone).toEqual({ summary: null })
  // An answer that does not reach it is not kept as sent, nor taken for one that is (iOS).
  const { items } = await window.request('agentInbox.list', { status: 'open' })
  const { id } = items.find((item) => item.sessionId === damaged)!
  const answer = window.request('agentInbox.answer', { id, answer: { text: 'Go on' } })
  await expect(answer).rejects.toMatchObject({ ...why, code: 'conflict' })
  expect(await inbox(host)).toEqual([...ids].sort())
  await host.stop()

  // The list reads by now, and the session is still known as one that did not.
  const next = await start(dir)
  expect(await listed(next)).toEqual([first, last].sort())
  expect(await told(next)).toEqual([])
  expect(await unreadable(next)).toEqual([])
  expect(await copiesIn(dir)).toEqual([copy])
  expect(await inbox(next)).toEqual([...ids].sort())
  expect(await readFile(prefix, 'utf8')).toBe('{}')
  await next.stop()

  // Put back as it was before the damage, the session has all it had.
  await writeFile(file, JSON.stringify(saved))
  const repaired = await start(dir)
  expect(await listed(repaired)).toEqual([...ids].sort())
  const later = repaired.connect()
  await later.open(damaged)
  expect(JSON.stringify(later.entries(damaged))).toContain('needle-beta')
  expect(await inbox(repaired)).toEqual([...ids].sort())
})

it('keeps what belongs to every session when the list is not valid JSON', async () => {
  const { dir, file, ids } = await threeSessions()
  const text = (await readFile(file, 'utf8')).slice(0, -20)
  await writeFile(file, text)

  const host = await start(dir)
  expect(await listed(host)).toEqual([])
  const [copy] = await copiesIn(dir)
  const backup = path.join(dir, 'state', copy!)
  expect(await readFile(backup, 'utf8')).toBe(text)
  expect(await told(host)).toEqual([])
  expect(await unreadable(host)).toMatchObject([{ kind: 'sessions', entries: null, copy: backup }])
  expect(await inbox(host)).toEqual([...ids].sort())
})

it('keeps a dispatch ledger that did not all read before it is written again', async () => {
  const dir = await tempFolder('yuyu-damaged-')
  const file = path.join(dir, 'state', 'bots-requests.json')
  const text = JSON.stringify({ version: 1, requests: [{ id: 'r1', sessionId: 's1' }] })
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)

  const host = await start(dir)
  await host.connect().request('bots.list', undefined)
  const [copy] = await copiesIn(dir)
  const backup = path.join(dir, 'state', copy!)
  expect(await told(host)).toEqual([])
  expect(await unreadable(host)).toMatchObject([{ kind: 'botRequests', entries: 1, copy: backup }])
  await host.stop()
  expect(await readFile(backup, 'utf8')).toBe(text)
})

it('isolates damaged settings snapshots and retries them on the next start', async () => {
  const dir = await tempFolder('settings-review-')
  const first = await start(dir)
  const window = first.connect()
  const create = (name: string) =>
    window.request('bots.create', { name, handle: name, agentId: 'fake-agent' })
  const bad = await create('alpha')
  const good = await create('beta')
  const routine = await window.request('routines.create', {
    name: 'Read',
    prompt: 'Read notes',
    agentId: 'fake-agent',
    botId: bad.id,
    projectPath: null,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 15,
    keptRunSessions: 10,
  })
  await first.stop()

  const folder = path.join(dir, 'state', 'bot-settings-review')
  await mkdir(folder, { recursive: true })
  const config = (id: string) => path.join(dir, 'bots', id, 'bot.json')
  const backup = (key: string) => path.join(folder, key + '.saved')
  const approved = await readFile(config(bad.id), 'utf8')
  const routines = path.join(dir, 'state', 'routines.json')
  const scheduled = await readFile(routines, 'utf8')
  await writeFile(backup(bad.id), '{')
  await writeFile(backup('routines'), '{"text":42}')
  const approvedGood = await readFile(config(good.id), 'utf8')
  await writeFile(backup(good.id), JSON.stringify({ text: approvedGood }))
  await writeFile(config(good.id), '{}')
  await writeFile(config(bad.id), JSON.stringify({ ...JSON.parse(approved), name: 'unreviewed' }))

  const next = await start(dir)
  const port = next.connect()
  expect((await port.request('bots.list', undefined)).bots.map((b) => b.id)).toEqual([good.id])
  expect((await port.request('routines.list', undefined)).routines).toEqual([])
  await expect(next.host.routines.listRawForSync()).rejects.toThrow()
  await expect(port.request('routines.runNow', { routineId: routine.id })).rejects.toThrow()
  await next.host.bots.roleTurns.begin('outside-child', 'outside')
  await next.host.bots.roleTurns.finish('outside-child')
  await next.stop()
  expect(await readFile(backup(bad.id), 'utf8')).toBe('{')
  expect(await readFile(backup('routines'), 'utf8')).toBe('{"text":42}')
  expect(await readFile(routines, 'utf8')).toBe(scheduled)

  await writeFile(backup('routines'), JSON.stringify({ text: scheduled }))
  const partial = await start(dir)
  const visible = await partial.connect().request('routines.list', undefined)
  expect(visible.routines[0]).toMatchObject({ id: routine.id, enabled: true, nextRunAt: null })
  await expect(partial.host.routines.runNow(routine.id)).rejects.toThrow()
  await partial.stop()

  await writeFile(backup(bad.id), JSON.stringify({ text: approved }))
  const repaired = (await start(dir)).connect()
  const { bots } = await repaired.request('bots.list', undefined)
  expect(bots.find((b) => b.id === bad.id)?.name).toBe('alpha')
  expect((await repaired.request('routines.list', undefined)).routines[0]?.id).toBe(routine.id)
})

it('holds Bot cleanup and keeps pending work with a damaged settings snapshot', async () => {
  const dir = await tempFolder('runtime-review-')
  const folder = path.join(dir, 'state', 'bot-settings-review')
  const runtime = path.join(dir, 'state', 'bots-runtime.json')
  const backup = path.join(folder, 'bots-runtime.saved')
  await mkdir(folder, { recursive: true })
  const text = JSON.stringify({ version: 1, heldCleanups: ['keep'] })
  await writeFile(runtime, text)
  await writeFile(backup, '{')
  const next = await start(dir)
  await next.connect().request('bots.list', undefined)
  const bots = next.host.bots
  expect(bots.workUnread).toBe(false)
  const actions = bots['deliveryActions']
  expect(actions.heldCleanups.has('keep')).toBe(false)
  await actions.sweepDeliveries()
  expect(actions['deliveriesSweptAt']).toBe(0)
  await bots['saveRuntimeNow']()
  await next.stop()
  expect(await readFile(runtime, 'utf8')).toBe(text)
  expect(await readFile(backup, 'utf8')).toBe('{')
})

it('keeps no copy and tells nothing when every file reads', async () => {
  const { dir, ids } = await threeSessions()
  const host = await start(dir)
  expect(await listed(host)).toEqual([...ids].sort())
  expect(await told(host)).toEqual([])
  await host.stop()
  expect((await readdir(path.join(dir, 'state'))).filter((n) => /corrupt|damaged/.test(n))).toEqual(
    [],
  )
})
