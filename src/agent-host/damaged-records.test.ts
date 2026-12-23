import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { DamagedRecords } from './damaged-records'
import { tempFolder } from './testing/temp'

let dir: string
let state: string
const log = (): void => {}

beforeEach(async () => {
  dir = await tempFolder('kettu-damaged-')
  state = path.join(dir, 'state')
  await mkdir(state, { recursive: true })
})

async function loaded(): Promise<DamagedRecords> {
  const damaged = new DamagedRecords(dir, log)
  await damaged.load()
  return damaged
}

/** A copy as the host keeps one of a file that did not all read. */
async function copyOf(name: string): Promise<string> {
  const backup = path.join(state, `${name}.corrupt-2026-10-20T12-00-00-000Z.json`)
  await writeFile(backup, '{}')
  return backup
}

it('knows the records that did not read for as long as the copy is there', async () => {
  const backup = await copyOf('sessions.json')
  const first = await loaded()
  await first.note('sessions', { backup, records: [{ id: 's1', agentId: 7 }, { id: 's2' }] })
  for (const damaged of [first, await loaded()]) {
    expect(damaged.mayBe('sessions', 's1')).toBe(true)
    expect(damaged.mayBe('sessions', 's2')).toBe(true)
    expect(damaged.mayBe('sessions', 's3')).toBe(false)
    expect(damaged.mayBe('bot-requests', 's1')).toBe(false)
  }
  await rm(backup)
  expect((await loaded()).mayBe('sessions', 's1')).toBe(false)
})

it('takes every missing record for one that did not read when it cannot tell', async () => {
  const damaged = await loaded()
  expect(damaged.mayBe('sessions', 's1')).toBe(false)
  // A record without a usable id, then a file that gave nothing at all.
  await damaged.note('sessions', { backup: await copyOf('sessions.json'), records: [{ id: 4 }] })
  expect(damaged.mayBe('sessions', 's1')).toBe(true)
  expect(damaged.mayBe('bot-requests', 'r1')).toBe(false)
  await damaged.note('bot-requests', { backup: await copyOf('bots-requests.json'), records: null })
  expect(damaged.mayBe('bot-requests', 'r1')).toBe(true)
})

it('knows the work session of a request that did not read', async () => {
  const damaged = await loaded()
  const backup = await copyOf('bots-requests.json')
  await damaged.note('bot-requests', { backup, records: [{ id: 'r1', sessionId: 's1' }] })
  await damaged.note('bot-requests', { backup, records: [{ id: 'r2', sessionId: null }] })
  expect(damaged.mayBe('bot-requests', 'r1')).toBe(true)
  expect(damaged.mayBe('bot-requests', 's1')).toBe(true)
  expect(damaged.mayBe('bot-requests', 's2')).toBe(false)
  await damaged.note('bot-requests', { backup, records: [{ id: 'r3', sessionId: 9 }] })
  expect(damaged.mayBe('bot-requests', 's2')).toBe(true)
})

it('knows what the sessions that did not read hang on', async () => {
  const damaged = await loaded()
  const backup = await copyOf('sessions.json')
  const inWorktree = { id: 's2', parentId: null, worktree: { path: '/wt/a' } }
  await damaged.note('sessions', { backup, records: [{ id: 's1', parentId: 'p1' }, inWorktree] })
  expect(damaged.mayUse('p1')).toBe(true)
  expect(damaged.mayUse('/wt/a')).toBe(true)
  expect(damaged.mayUse('/wt/b')).toBe(false)
  expect(damaged.mayUse('s1')).toBe(false)
  // The parent of a session that did not read is not missing for that.
  expect(damaged.mayBe('sessions', 'p1')).toBe(false)

  // What a list that gave nothing held is older than every session listed now.
  await damaged.note('sessions', { backup, records: null })
  expect(damaged.mayUse('/wt/b')).toBe(false)
})

it.each([
  ['its parent', { id: 's1' }],
  ['its worktree', { id: 's1', parentId: null, worktree: 7 }],
])('takes any session for one in use when a record does not tell %s', async (_what, record) => {
  const damaged = await loaded()
  await damaged.note('sessions', { backup: await copyOf('sessions.json'), records: [record] })
  expect(damaged.mayUse('p1')).toBe(true)
})

it.each([
  'agent-inbox.json',
  'bots-handoffs.json',
  'bots-requests.json',
  'dispatches.json',
  'returned.json',
  'threads.db',
  'workflow-suggestions.json',
])('does not know what is still open while a copy of %s is there', async (name) => {
  await copyOf('sessions.json')
  expect((await loaded()).openWork).toBe(false)
  const backup = await copyOf(name)
  expect((await loaded()).openWork).toBe(true)
  await rm(backup)
  expect((await loaded()).openWork).toBe(false)
})

it('takes a folder that is not there for a first start, not one it cannot list', async () => {
  await rm(state, { recursive: true })
  expect((await loaded()).openWork).toBe(false)
  await writeFile(state, '')
  const damaged = new DamagedRecords(dir, log)
  await damaged.load().catch(() => {})
  expect(damaged.openWork).toBe(true)
})

it('tells of each copy once, across starts and windows', async () => {
  const sessions = await copyOf('sessions.json')
  const requests = await copyOf('bots-requests.json')
  const first = await loaded()
  await first.note('sessions', { backup: sessions, records: [{ id: 's1' }, { id: 's2' }] })
  await first.note('bot-requests', { backup: requests, records: null })
  const second = await loaded()
  const told = await Promise.all([second.take(), second.take()])
  expect(told.flat()).toEqual([
    { kind: 'sessions', count: 2, backup: sessions },
    { kind: 'bot-requests', count: null, backup: requests },
  ])
  await second.flush()
  const third = await loaded()
  expect(await third.take()).toEqual([])
  expect(third.mayBe('sessions', 's1')).toBe(true)
})

it('tells of a copy only once it is there', async () => {
  const backup = path.join(state, 'sessions.json.corrupt-2026-10-20T12-00-00-000Z.json')
  const damaged = await loaded()
  await damaged.note('sessions', { backup, records: [{ id: 's1' }] })
  expect(await damaged.take()).toEqual([])
  expect(damaged.mayBe('sessions', 's1')).toBe(true)
  await copyOf('sessions.json')
  expect(await damaged.take()).toEqual([{ kind: 'sessions', count: 1, backup }])
})

it('rules nothing out while its own file does not read', async () => {
  const file = path.join(state, 'damaged-records.json')
  await writeFile(file, '{ not json')
  const damaged = await loaded()
  expect(damaged.mayBe('sessions', 's1')).toBe(true)
  expect(damaged.mayUse('/wt/a')).toBe(true)
  await damaged.flush()
  const next = await loaded()
  expect(next.mayBe('bot-requests', 'r1')).toBe(true)
  expect(await next.take()).toEqual([])

  const newer = JSON.stringify({ version: 9, files: [] })
  await writeFile(file, newer)
  const older = await loaded()
  expect(older.mayBe('sessions', 's1')).toBe(true)
  expect(older.mayUse('/wt/a')).toBe(true)
  await older.flush()
  expect(await readFile(file, 'utf8')).toBe(newer)
})

it('writes no file while everything reads', async () => {
  const damaged = await loaded()
  expect(await damaged.take()).toEqual([])
  await damaged.flush()
  expect(await readdir(state)).toEqual([])
})
