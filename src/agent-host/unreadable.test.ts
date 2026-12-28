import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blockFileWrites, clearBlockedFileWrites } from '../main/testing/block-write'
import { corruptName, sessionsFile, type SessionRecord, type SessionsFile } from './storage'
import { tempFolder } from './testing/temp'
import { UnreadableEntries, unreadableNotices } from './unreadable'
import { UnreadableRows } from './unreadable-rows'

const log = (): void => {}
let dir: string
let state: string
let file: string

beforeEach(async () => {
  dir = await tempFolder('kettu-unreadable-')
  state = path.join(dir, 'state')
  file = path.join(state, 'sessions.json')
  await mkdir(state, { recursive: true })
})

afterEach(() => {
  clearBlockedFileWrites()
  vi.restoreAllMocks()
})

const session = (id: string): SessionRecord => ({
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
})

const listOf = (...sessions: unknown[]): string => JSON.stringify({ version: 1, sessions })
const copies = async (): Promise<string[]> =>
  (await readdir(state)).filter((name) => name.includes('.corrupt-'))
const onDisk = async (): Promise<string[]> =>
  (JSON.parse(await readFile(file, 'utf8')) as SessionsFile).sessions.map(({ id }) => id)

async function load() {
  const store = sessionsFile(dir, log)
  const { sessions } = await store.load()
  return { store, ids: sessions.map(({ id }) => id), unreadable: store.unreadable! }
}

describe('a session list with a damaged entry', () => {
  const damaged = { ...session('b'), createdAt: 'yesterday' }

  it('keeps every other session, and the original before it is written again', async () => {
    const original = listOf(session('a'), damaged, session('c'))
    await writeFile(file, original)
    const { ids, unreadable } = await load()
    expect(ids).toEqual(['a', 'c'])
    expect(await onDisk()).toEqual(['a', 'c'])
    const [copy] = await copies()
    expect(await readFile(path.join(state, copy!), 'utf8')).toBe(original)
    expect(unreadable.notices()).toEqual([
      {
        id: copy,
        kind: 'sessions',
        entries: 1,
        sessionNames: ['b'],
        copy: path.join(state, copy!),
      },
    ])
  })

  it('knows in later runs that the session is not gone', async () => {
    await writeFile(file, listOf(session('a'), damaged))
    await load()
    const { unreadable } = await load()
    expect(unreadable.any).toBe(true)
    expect(unreadable.mayHold('b')).toBe(true)
    expect(unreadable.mayHold('x')).toBe(false)
  })

  it('takes any session for the one whose id did not read', async () => {
    await writeFile(file, listOf(session('a'), null))
    expect((await load()).unreadable.mayHold('x')).toBe(true)
  })

  it('tells of a copy once, and makes one of the same damage once', async () => {
    const original = listOf(session('a'), damaged)
    for (let start = 0; start < 3; start++) {
      await writeFile(file, original)
      const { unreadable } = await load()
      const notices = await unreadableNotices([unreadable])
      expect(notices).toHaveLength(start === 0 ? 1 : 0)
      await unreadableNotices(
        [unreadable],
        notices.map(({ id }) => id),
      )
    }
    expect(await copies()).toHaveLength(1)
    await writeFile(file, listOf(session('a'), { ...session('d'), origin: 7 }))
    expect((await load()).unreadable.notices()).toHaveLength(1)
    expect(await copies()).toHaveLength(2)
  })

  it('brings back an entry this version can read', async () => {
    await writeFile(file, listOf(session('a'), { ...session('b'), agentId: 'later-agent' }))
    await load()
    // As a version that knows the agent finds it.
    const kept = path.join(state, 'sessions-unreadable.json')
    await writeFile(kept, (await readFile(kept, 'utf8')).replace('later-agent', 'codex'))
    const { ids, unreadable } = await load()
    expect(ids).toEqual(['a', 'b'])
    expect(await onDisk()).toEqual(['a', 'b'])
    expect(unreadable.any).toBe(false)
    expect((await load()).ids).toEqual(['a', 'b'])
  })

  it('reads an entry with fields it does not know', async () => {
    await writeFile(file, listOf({ ...session('a'), later: { much: true } }))
    const { ids, unreadable } = await load()
    expect(ids).toEqual(['a'])
    expect(unreadable.any).toBe(false)
    expect(await copies()).toEqual([])
  })
})

describe('a session list that is not JSON', () => {
  it('leaves one copy however often it is read, and says so in later runs', async () => {
    await writeFile(file, '{"version":1,"sess')
    expect((await load()).ids).toEqual([])
    const { store, unreadable } = await load()
    expect(await copies()).toHaveLength(1)
    expect(await readFile(path.join(state, (await copies())[0]!), 'utf8')).toBe(
      '{"version":1,"sess',
    )
    expect(unreadable.notices()).toMatchObject([{ entries: null }])
    store.save({ version: 1, sessions: [session('new')] })
    await store.flush()
    const later = await load()
    expect(later.ids).toEqual(['new'])
    expect(later.unreadable.mayHold('x')).toBe(true)
  })

  it('holds nothing back once the user removed the copy', async () => {
    await writeFile(file, 'broken')
    const { store } = await load()
    store.save({ version: 1, sessions: [] })
    await store.flush()
    await rm(path.join(state, (await copies())[0]!))
    expect((await load()).unreadable.any).toBe(false)
  })
})

describe('the entries kept aside', () => {
  const kept = (): string => path.join(state, 'sessions-unreadable.json')

  it('count as lost when their own file is damaged', async () => {
    await writeFile(file, listOf(session('a')))
    await writeFile(kept(), 'broken')
    const { ids, unreadable } = await load()
    expect(ids).toEqual(['a'])
    expect(unreadable.mayHold('x')).toBe(true)
    expect(await copies()).toHaveLength(1)
  })

  it('are left alone when a newer version wrote them', async () => {
    const newer = JSON.stringify({ version: 2, more: [] })
    await writeFile(kept(), newer)
    await writeFile(file, listOf(session('a'), null))
    const { unreadable } = await load()
    expect(unreadable.mayHold('x')).toBe(true)
    expect(await readFile(kept(), 'utf8')).toBe(newer)
    expect(await copies()).toHaveLength(1)
  })

  it('are left alone and hold everything when they cannot be read or copied', async () => {
    const list = listOf(session('a'), null)
    const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      // Reading a folder fails for every user on every system.
      ['read', () => mkdir(kept()), async () => (await stat(kept())).isDirectory()],
      ['copied', () => writeFile(kept(), 'broken'), () => readFile(kept(), 'utf8')],
    ]
    for (const [what, damage, content] of cases) {
      await rm(state, { recursive: true, force: true })
      await mkdir(state)
      await writeFile(file, list)
      await damage()
      const before = await content()
      if (what === 'copied') {
        vi.spyOn(
          UnreadableEntries.prototype as unknown as { copyOf(target: string): Promise<string> },
          'copyOf',
        ).mockRejectedValueOnce(new Error('ENOSPC'))
      }
      const { store, unreadable } = await load()
      expect(store.readOnly, what).toBe(true)
      expect(unreadable.stateUnread, what).toBe(true)
      expect(unreadable.stateHoldFiles(), what).toEqual([kept()])
      expect(unreadable.mayHold('x'), what).toBe(true)
      // What was found in the list meanwhile is not written over it either.
      expect(await copies(), what).toHaveLength(1)
      expect(await content(), what).toEqual(before)
      expect(await readFile(file, 'utf8'), what).toBe(list)
    }
  })

  it('take on the copies of a damaged database once', async () => {
    const entries = new UnreadableEntries(
      path.join(state, 'bots-requests.json'),
      'botRequests',
      log,
    )
    for (const suffix of ['', '-wal', '-shm']) {
      await writeFile(path.join(state, `bots.db.corrupt-2026${suffix}`), '')
    }
    await entries.noteDatabase('bots.db', 'botRecords')
    await entries.noteDatabase('bots.db', 'botRecords')
    expect(entries.notices()).toMatchObject([{ kind: 'botRecords', entries: null }])
    expect(entries.any).toBe(true)
    expect(entries.mayHold('req-1')).toBe(true)
  })

  it('is not written over until it is written down what did not read', async () => {
    const original = listOf(session('a'), { ...session('b'), createdAt: 'yesterday' })
    await writeFile(file, original)
    const unblock = blockFileWrites(kept())
    const partial = await load()
    expect(partial.store.readOnly).toBe(true)
    expect(partial.ids).toEqual(['a'])
    partial.store.save({ version: 1, sessions: [session('a')] })
    await partial.store.flush()
    expect(await readFile(file, 'utf8')).toBe(original)

    // Whole-file corruption (recover -> lose) also stays read-only when state file cannot write.
    await writeFile(file, '{ not json')
    const lost = await load()
    expect(lost.store.readOnly).toBe(true)
    lost.store.save({ version: 1, sessions: [] })
    await lost.store.flush()
    expect(await readFile(file, 'utf8')).toBe('{ not json')

    // Damaged state file itself also stays read-only when it cannot be rewritten.
    await writeFile(file, listOf(session('a')))
    await writeFile(kept(), 'broken')
    const brokenState = await load()
    expect(brokenState.store.readOnly).toBe(true)
    brokenState.store.save({ version: 1, sessions: [] })
    await brokenState.store.flush()
    expect(await readFile(file, 'utf8')).toBe(listOf(session('a')))

    unblock()
    await rm(kept(), { force: true })
    await writeFile(file, original)
    const recovered = await load()
    expect(recovered.store.readOnly).toBe(false)
    expect(await onDisk()).toEqual(['a'])
  })

  it('is not written over while it cannot be kept', async () => {
    await writeFile(file, '{ not json')
    const copySpy = vi
      .spyOn(
        UnreadableEntries.prototype as unknown as { copyOf(target: string): Promise<string> },
        'copyOf',
      )
      .mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
    const failed = await load()
    expect(failed.store.readOnly).toBe(true)
    failed.store.save({ version: 1, sessions: [] })
    await failed.store.flush()
    expect(await readFile(file, 'utf8')).toBe('{ not json')
    copySpy.mockRestore()

    const ok = await load()
    expect(ok.store.readOnly).toBe(false)
    expect(await copies()).toHaveLength(1)
    expect(await readFile(path.join(state, (await copies())[0]!), 'utf8')).toBe('{ not json')
  })

  it('clears single unreadable entries once every copy is removed, and keeps them while any stays', async () => {
    await writeFile(file, listOf(session('a'), { ...session('b'), createdAt: 'yesterday' }))
    await load()
    await writeFile(file, listOf(session('a'), { ...session('c'), origin: 7 }))
    await load()
    const [first, second] = (await copies()).sort()
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()

    // Removing one of two copies cannot tell which entries belong to which copy, so all stay.
    await rm(path.join(state, first!))
    const partial = await load()
    expect(partial.unreadable.any).toBe(true)
    expect(partial.unreadable.mayHold('b')).toBe(true)
    expect(partial.unreadable.mayHold('c')).toBe(true)

    // Once the last copy is removed, entries are cleared and persisted empty.
    await rm(path.join(state, second!))
    const cleared = await load()
    expect(cleared.unreadable.any).toBe(false)
    expect(cleared.unreadable.mayHold('b')).toBe(false)
    expect(JSON.parse(await readFile(kept(), 'utf8'))).toMatchObject({ copies: [], entries: [] })
  })

  it('treats unreadable entries missing or clearing the named field as matching mayName', async () => {
    const entries = new UnreadableEntries(
      path.join(state, 'bots-handoffs.json'),
      'botHandoffs',
      log,
    )
    await writeFile(
      path.join(state, 'bots-handoffs.json'),
      JSON.stringify({ version: 1, handoffs: [] }),
    )
    await entries.settle([{ list: 'handoffs', value: { id: 'ho-missing', status: 'running' } }])
    expect(entries.mayName('parentHandoffId', 'ho-parent')).toBe(true)

    const withNull = new UnreadableEntries(
      path.join(state, 'bots-handoffs-null.json'),
      'botHandoffs',
      log,
    )
    await writeFile(
      path.join(state, 'bots-handoffs-null.json'),
      JSON.stringify({ version: 1, handoffs: [] }),
    )
    await withNull.settle([{ list: 'handoffs', value: { id: 'ho-null', parentHandoffId: null } }])
    expect(withNull.mayName('parentHandoffId', 'ho-parent')).toBe(true)

    const withEmpty = new UnreadableEntries(
      path.join(state, 'bots-handoffs-empty.json'),
      'botHandoffs',
      log,
    )
    await writeFile(
      path.join(state, 'bots-handoffs-empty.json'),
      JSON.stringify({ version: 1, handoffs: [] }),
    )
    await withEmpty.settle([{ list: 'handoffs', value: { id: 'ho-empty', parentHandoffId: '' } }])
    expect(withEmpty.mayName('parentHandoffId', 'ho-parent')).toBe(true)

    const withOther = new UnreadableEntries(
      path.join(state, 'bots-handoffs-other.json'),
      'botHandoffs',
      log,
    )
    await writeFile(
      path.join(state, 'bots-handoffs-other.json'),
      JSON.stringify({ version: 1, handoffs: [] }),
    )
    await withOther.settle([
      { list: 'handoffs', value: { id: 'ho-other', parentHandoffId: 'ho-another' } },
    ])
    expect(withOther.mayName('parentHandoffId', 'ho-parent')).toBe(false)
    expect(withOther.mayName('parentHandoffId', 'ho-another')).toBe(true)
  })

  it('keeps revision unchanged and preserves entries on refresh until every copy is removed', async () => {
    await writeFile(file, listOf(session('a'), { ...session('b'), createdAt: 'yesterday' }))
    await load()
    await writeFile(file, listOf(session('a'), { ...session('c'), origin: 7 }))
    const { unreadable } = await load()
    const [first, second] = (await copies()).sort()
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    const revBefore = unreadable.revision

    // Removing one of two copies must not bump revision and must keep entries held by the other.
    await rm(path.join(state, first!))
    await unreadable.refresh()
    expect(unreadable.revision).toBe(revBefore)
    expect(unreadable.any).toBe(true)
    expect(unreadable.mayHold('b')).toBe(true)
    expect(unreadable.mayHold('c')).toBe(true)
    expect(unreadable.holdFiles()).toEqual([path.join(state, second!)])

    // Removing the last copy clears entries without bumping revision.
    await rm(path.join(state, second!))
    await unreadable.refresh()
    expect(unreadable.revision).toBe(revBefore)
    expect(unreadable.any).toBe(false)
    expect(unreadable.mayHold('b')).toBe(false)
    expect(unreadable.holdFiles()).toEqual([])
    expect(JSON.parse(await readFile(kept(), 'utf8'))).toMatchObject({ copies: [], entries: [] })
  })

  it('does not clear entries on refresh when strict state write failed in settle or lose', async () => {
    // settle(): write(true) fails -> bad record remains in the live file even if copy is deleted.
    const original = listOf(session('a'), { ...session('b'), createdAt: 'yesterday' })
    await writeFile(file, original)
    const unblockSettle = blockFileWrites(kept())
    const entries = new UnreadableEntries(file, 'sessions', log)
    await expect(
      entries.settle([{ list: 'sessions', value: { ...session('b'), createdAt: 'yesterday' } }]),
    ).rejects.toThrow()
    const [copy] = await copies()
    expect(copy).toBeTruthy()
    await rm(path.join(state, copy!))
    await entries.refresh()
    expect(entries.any).toBe(true)
    expect(entries.mayHold('b')).toBe(true)
    expect(entries.holdFiles()).toEqual([file])
    unblockSettle()

    // lose(): write(true) fails -> whole file stays unreadable even if copy is deleted.
    await rm(kept(), { force: true })
    await writeFile(file, '{ not json')
    const unblockLose = blockFileWrites(kept())
    const lost = new UnreadableEntries(file, 'sessions', log)
    await expect(lost.lose()).rejects.toThrow()
    const [lostCopy] = await copies()
    expect(lostCopy).toBeTruthy()
    await rm(path.join(state, lostCopy!))
    await lost.refresh()
    expect(lost.any).toBe(true)
    expect(lost.mayHold('x')).toBe(true)
    expect(lost.holdFiles()).toEqual([file])
    unblockLose()
  })

  it('does not treat an unreadable backup (EACCES) as removed on refresh', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    await writeFile(file, listOf(session('a'), { ...session('b'), createdAt: 'yesterday' }))
    const { unreadable } = await load()
    const [copy] = await copies()
    expect(copy).toBeTruthy()

    await chmod(state, 0o000)
    try {
      await expect(stat(path.join(state, copy!))).rejects.toMatchObject({ code: 'EACCES' })
      await unreadable.refresh()
      expect(unreadable.any).toBe(true)
      expect(unreadable.mayHold('b')).toBe(true)
      expect(unreadable.holdFiles()).toEqual([path.join(state, copy!)])
    } finally {
      await chmod(state, 0o700)
    }
  })
})

describe('rows of a database that do not read', () => {
  const NOW = 1_765_000_000_000
  const NEWER = { id: 'req-newer', botId: 'bot-1', agentId: 'agent-of-a-later-version' }
  const BROKEN = '{"id":"req-bro'
  const database = (): string => path.join(state, 'bots.db')
  const notes = (): string => path.join(state, 'bots.db-unreadable.json')
  const copiesOfRows = async (): Promise<string[]> =>
    (await readdir(state)).filter((name) => name.startsWith('bots.db-rows.corrupt-'))

  /**
   * A start that comes across `rows` among those of the database, which still has `others` that do
   * not read, or does not answer when they are null.
   */
  async function start(rows: readonly unknown[], others: readonly unknown[] | null = []) {
    const held: unknown[] = []
    const hold = (values: readonly unknown[]): void => void held.push(...values)
    const store = new UnreadableRows(database(), 'botRecords', log, hold, () => NOW)
    await store.load()
    store.note(rows)
    await store.check((ids) => {
      const isAsked = (row: unknown): boolean =>
        typeof row === 'string' || ids.includes((row as { id: string }).id)
      store.note(others?.filter(isAsked) ?? [])
      return Promise.resolve(others !== null)
    })
    return { store, held, told: await unreadableNotices([store]) }
  }

  it('hold back until the copy of them is removed, and are told of once', async () => {
    const first = await start([NEWER, BROKEN])
    expect(first.held).toEqual([NEWER, BROKEN])
    const [name] = await copiesOfRows()
    const copy = path.join(state, name!)
    expect(first.told).toEqual([{ id: name, kind: 'botRecords', entries: 2, copy }])
    expect(JSON.parse(await readFile(copy, 'utf8'))).toEqual({
      file: 'bots.db',
      count: 2,
      rows: [NEWER, BROKEN],
    })
    if (process.platform !== 'win32') {
      for (const kept of [copy, notes()]) expect((await stat(kept)).mode & 0o777).toBe(0o600)
    }
    expect(await unreadableNotices([first.store], [name!])).toEqual([])

    const again = await start([NEWER, BROKEN])
    expect(again).toMatchObject({ held: [NEWER, BROKEN], told: [] })
    expect(await copiesOfRows()).toEqual([name])

    await rm(copy)
    for (let i = 0; i < 2; i++) {
      expect(await start([NEWER, BROKEN])).toMatchObject({ held: [], told: [] })
      expect(await copiesOfRows()).toEqual([])
    }
  })

  it('hold back again when there is another one, or one holds something else', async () => {
    await start([NEWER])
    await rm(path.join(state, (await copiesOfRows())[0]!))
    const { held, told } = await start([NEWER, BROKEN])
    expect(held).toEqual([BROKEN])
    expect(told).toMatchObject([{ entries: 1 }])
    expect(JSON.parse(await readFile(told[0]!.copy, 'utf8'))).toMatchObject({ rows: [BROKEN] })

    const changed = { ...NEWER, status: 'running' }
    expect(await start([changed, BROKEN])).toMatchObject({
      held: [changed, BROKEN],
      told: [{ entries: 1 }, { entries: 1 }],
    })
    expect(await copiesOfRows()).toHaveLength(2)
  })

  it('hold back as well when a start does not come across them, unless they read by then', async () => {
    await start([NEWER])
    expect(await start([], [NEWER])).toMatchObject({ held: [NEWER], told: [{ entries: 1 }] })
    expect((await start([], null)).held).toEqual([null])
    expect(await start([], [])).toMatchObject({ held: [], told: [] })
    await start([BROKEN])
    expect(await start([], [BROKEN])).toMatchObject({ held: [BROKEN], told: [{ entries: 1 }] })
    expect(await start([], [])).toMatchObject({ held: [], told: [] })
  })

  it('hold back while neither the copy nor the note of it can be written', async () => {
    const unblock = blockFileWrites(corruptName(`${database()}-rows`, NOW))
    expect(await start([NEWER])).toMatchObject({ held: [NEWER], told: [] })
    expect(await copiesOfRows()).toEqual([])
    unblock()

    const release = blockFileWrites(notes())
    for (let i = 0; i < 2; i++) {
      expect(await start([NEWER])).toMatchObject({ held: [NEWER], told: [{ entries: 1 }] })
      expect(await copiesOfRows()).toHaveLength(1)
    }
    release()
    expect(await start([], [NEWER])).toMatchObject({ held: [NEWER], told: [{ entries: 1 }] })
    await rm(path.join(state, (await copiesOfRows())[0]!))
    expect(await start([NEWER])).toMatchObject({ held: [], told: [] })
  })

  it('hold back by the copies there when the note of them is damaged', async () => {
    await start([NEWER])
    await writeFile(notes(), 'broken')
    expect(await start([], [NEWER])).toMatchObject({ held: [NEWER], told: [{ entries: 1 }] })
    await writeFile(notes(), 'broken')
    await writeFile(path.join(state, (await copiesOfRows())[0]!), 'broken')
    expect(await start([], [])).toMatchObject({ held: [null], told: [{ entries: null }] })
  })

  it('are left alone when a newer version noted them', async () => {
    const newer = JSON.stringify({ version: 2, more: [] })
    await writeFile(notes(), newer)
    expect((await start([NEWER])).held).toEqual([null, NEWER])
    expect(await readFile(notes(), 'utf8')).toBe(newer)
    expect(await copiesOfRows()).toEqual([])
  })

  it('do not count as a damaged database, which holds back all there is', async () => {
    await start([NEWER])
    const file = path.join(state, 'bots-requests.json')
    const entries = new UnreadableEntries(file, 'botRequests', log)
    await entries.load()
    await entries.noteDatabase('bots.db', 'botRecords')
    expect(entries.any).toBe(false)
    expect(entries.notices()).toEqual([])
  })

  it('releases removed copy rows on refresh while keeping others, persists dealtWith, and stays clear after restart', async () => {
    let clock = NOW
    const live = new UnreadableEntries(path.join(state, 'bots-requests.json'), 'botRequests', log)
    const makeStore = () =>
      new UnreadableRows(
        database(),
        'botRecords',
        log,
        (values) => live.noteLive('requests', values),
        () => clock,
        (keptRows) => live.keepLive('requests', keptRows),
      )

    const first = makeStore()
    await first.load()
    first.note([NEWER])
    await first.check(async () => true)
    clock += 1_000
    first.note([BROKEN])
    await first.settled()

    const [copyNewer, copyBroken] = (await copiesOfRows()).sort()
    expect(copyNewer).toBeTruthy()
    expect(copyBroken).toBeTruthy()
    expect(first.holdFiles().sort()).toEqual([
      path.join(state, copyNewer!),
      path.join(state, copyBroken!),
    ])
    expect(live.mayHold('req-newer')).toBe(true)
    expect(live.mayHold('other-id')).toBe(true)

    // Remove only the first copy: NEWER is released and recorded in dealtWith, BROKEN stays held.
    await rm(path.join(state, copyNewer!))
    await first.refresh()
    expect(first.holdFiles()).toEqual([path.join(state, copyBroken!)])
    expect(live.any).toBe(true)
    expect(live.mayHold('other-id')).toBe(true)
    const persisted = JSON.parse(await readFile(notes(), 'utf8')) as {
      copies: { name: string }[]
      dealtWith: string[]
    }
    expect(persisted.copies.map(({ name }) => name)).toEqual([copyBroken])
    expect(persisted.dealtWith).toHaveLength(1)

    // Remove the second copy: live clears completely and persists dealtWith for both rows.
    await rm(path.join(state, copyBroken!))
    await first.refresh()
    expect(first.holdFiles()).toEqual([])
    expect(live.any).toBe(false)
    expect(live.mayHold('req-newer')).toBe(false)

    // After restart, neither previously dealt-with row holds back again.
    expect(await start([NEWER, BROKEN])).toMatchObject({ held: [], told: [] })
  })

  it('tracks live untouched notices for files that could not be read and clears them on reload', async () => {
    const entries = new UnreadableEntries(path.join(state, 'providers.json'), 'providers', log)
    entries.noteUntouched()
    entries.noteUntouched()
    expect(entries.holdFiles()).toEqual([path.join(state, 'providers.json')])
    expect(entries.any).toBe(true)
    expect(entries.notices()).toEqual([
      {
        id: 'providers.json:unreadable',
        kind: 'providers',
        entries: null,
        copy: path.join(state, 'providers.json'),
        untouched: true,
      },
    ])
    await entries.seen(new Set(['providers.json:unreadable']))
    expect(entries.notices()).toEqual([])
    entries.clearUntouched()
    expect(entries.holdFiles()).toEqual([])
    expect(entries.any).toBe(false)
  })
})
