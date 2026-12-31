import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadEntry } from '@shared/thread'
import { inThreadWorker } from '../testing/thread-worker'
import { ThreadDb, ThreadDbError } from './db'
import {
  compactStoredToolEntry,
  DIFF_COMPACTION_STATE_KEY,
  DiffCompactor,
  KTGZ_BACKFILL_STATE_KEY,
} from './diff-compactor'
import { decodeStoredEntryRow } from './entry-codec'
import { ENTRY_COMPACTION_KEY } from './entry-compaction'
import type { ThreadHead } from './model'
import { startThreadService } from './service'
import { ThreadStore } from './store'

const head: ThreadHead = { agentId: 'fake-agent', acpSessionId: 'test' }
const dirs: string[] = []
const close: (() => void)[] = []

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'thread-compact-'))
  dirs.push(dir)
  const file = path.join(dir, 'threads.db')
  const legacy = ThreadDb.open(file, () => {})
  close.push(() => legacy.close())
  const raw = new DatabaseSync(file)
  close.push(() => raw.close())
  const rows = () =>
    raw.prepare('SELECT entry_id, json, json_zstd FROM entries ORDER BY session_id, pos').all()
  return { file, legacy, raw, rows }
}

afterEach(() => {
  for (const cleanup of close.splice(0).reverse()) cleanup()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function reply(id: string, count = 500, streaming = false): ThreadEntry {
  return { kind: 'agent', id, streaming, markdown: '\u754c'.repeat(count), attachments: [] }
}

function edit(id: string, text: string): ThreadEntry {
  return {
    kind: 'tool',
    id,
    title: 'Edit',
    toolKind: 'edit',
    status: 'completed',
    content: [{ type: 'diff', path: 'file', oldText: text, newText: text + 'more\n' }],
    locations: [],
    permission: null,
    permissionResult: null,
  }
}

async function runWriter(file: string) {
  const { promise, resolve } = Promise.withResolvers<void>()
  const handle = startThreadService(
    { file, contentDir: null },
    () => {},
    undefined,
    { startDelayMs: 60_000 },
    { startDelayMs: 0, sliceRestMs: 0, batchSize: 1, onIdle: resolve },
  )
  try {
    await promise
  } finally {
    handle({ id: 1, op: 'close' })
  }
}

describe('lossless entry compaction', () => {
  it('uses checksummed binary frames for new settled rows in the default worker', async () => {
    const { file, rows } = fixture()
    const store = new ThreadStore({
      file,
      createWorker: (data) => inThreadWorker(data, { startDelayMs: 60_000 }),
      log: () => {},
    })
    try {
      await store.ready
      const messages = [reply('medium'), reply('stream', 5000, true), reply('small', 10)]
      await store.write('s', { head, entries: messages.map((entry, pos) => ({ entry, pos })) })
      const saved = rows()
      expect(saved[0]!.json_zstd).toBeInstanceOf(Uint8Array)
      expect(saved[0]!.json).toBe('')
      expect(saved.slice(1).every((row) => row.json_zstd === null)).toBe(true)
      expect((await store.page('s', null))?.entries).toEqual(messages)
      const broken = Uint8Array.from(saved[0]!.json_zstd as Uint8Array)
      broken[broken.length - 1] = broken.at(-1)! ^ 1
      expect(decodeStoredEntryRow('', broken)).toBeNull()
    } finally {
      await store.close()
    }
  })

  it('revisits plaintext and KTGZ after both older passes finished without touching live rows', async () => {
    const { file, legacy, rows, raw } = fixture()
    const messages = [reply('medium'), reply('large', 5000), reply('live', 5000, true)]
    legacy.write('s', { head, entries: messages.map((entry, pos) => ({ entry, pos })) })
    for (const key of [DIFF_COMPACTION_STATE_KEY, KTGZ_BACKFILL_STATE_KEY]) {
      legacy.maintenanceSet(key, '{"status":"done"}')
    }
    const before = rows()
    expect(String(before[1]!.json)).toMatch(/^KTGZ:/)
    const marks = () => raw.prepare('SELECT * FROM threads').all()
    const mark = marks()
    await runWriter(file)
    const after = rows()
    expect(after.map((row) => row.json_zstd !== null)).toEqual([true, true, false])
    expect(after[2]).toEqual(before[2])
    expect(legacy.page('s', null)?.entries).toEqual(messages)
    expect(marks()).toEqual(mark)
    await runWriter(file)
    expect(rows()).toEqual(after)
  })

  it('keeps page boundaries, history and search stable for a reader open during a rewrite', async () => {
    const { legacy, file } = fixture()
    const entries = Array.from({ length: 75 }, (_, pos) => {
      const id = String(pos)
      const entry: ThreadEntry =
        pos % 5 === 0
          ? { kind: 'user', id, content: [{ type: 'text', text: id }] }
          : reply(id, pos % 2 ? 500 : 5000)
      return { entry, pos }
    })
    legacy.write('s', { head, entries })
    const reader = ThreadDb.openReader(file, () => {})
    close.push(() => reader.close())
    function snapshot() {
      const latest = reader.page('s', null)!
      expect(latest.older).not.toBeNull()
      return {
        latest,
        older: reader.page('s', latest.older),
        window: reader.pageWindow('s', 70, { from: 55 }),
        history: reader.history('s', null, 3),
        messages: reader.messagesIn('s', 0, entries.length),
        outputs: reader.outputs('s'),
        outline: reader.outline('s'),
      }
    }
    const before = snapshot()
    await runWriter(file)
    expect(snapshot()).toEqual(before)
    expect(reader.load('s')?.entries).toEqual(entries)
    expect(reader.restoreEntryJson('s', '1')).toBe(false)
  })

  it('isolates an unreadable frame without persisting the warning over the original row', () => {
    const { legacy, raw, rows } = fixture()
    const entries = [reply('a'), reply('b'), reply('c')].map((entry, pos) => ({ entry, pos }))
    legacy.write('s', { head, entries })
    raw.exec("UPDATE entries SET json = '', json_zstd = x'010203' WHERE pos = 1")
    const before = rows()
    expect(legacy.page('s', null)?.entries).toMatchObject([
      entries[0]!.entry,
      { kind: 'notice', severity: 'error', id: 'b' },
      entries[2]!.entry,
    ])
    const loaded = legacy.load('s')!
    expect(loaded.entries).toHaveLength(3)
    expect(legacy.windowEncoded('s', true)).not.toBeNull()
    expect(legacy.loadEncoded('s')).not.toBeNull()
    expect(() => legacy.loadEncoded('s', undefined, true)).toThrow(ThreadDbError)
    expect(() => legacy.write('s', { head, entries: loaded.entries, replace: true })).toThrow(
      ThreadDbError,
    )
    expect(rows()).toEqual(before)
  })
})

describe('resumable entry rewrites', () => {
  it('preserves malformed legacy encodings and invalid entry shapes byte for byte', () => {
    const { legacy, raw, rows } = fixture()
    const entries = ['a', 'b', 'c', 'd'].map((id, pos) => ({ pos, entry: reply(id, 5000) }))
    legacy.write('s', { head, entries })
    raw.exec(`
      UPDATE entries SET json = json || '!trailing' WHERE pos = 0;
      UPDATE entries SET json = substr(json, 1, 9) || '%' || substr(json, 10) WHERE pos = 1;
    `)
    raw
      .prepare('UPDATE entries SET json = ? WHERE pos = 2')
      .run(JSON.stringify({ ...reply('c'), markdown: 42, padding: 'a'.repeat(2048) }))
    const before = rows()
    for (let i = 0; i < 4; i++) legacy.compactEntryBatch(1)
    expect(rows().slice(0, 3)).toEqual(before.slice(0, 3))
    expect(rows()[3]!.json_zstd).toBeInstanceOf(Uint8Array)
  })

  it.each([
    ['a negative position', 'pos = -10'],
    ['a position outside the safe integer range', 'pos = 9223372036854775807'],
    ['an invalid UTF-8 session id', "session_id = CAST(x'61ff' AS TEXT)"],
  ])('resumes past %s without rewriting the damaged row', (_, mutation) => {
    const { legacy, raw, file } = fixture()
    for (const id of ['a', 'b']) {
      legacy.write(id, { head, entries: [{ pos: 0, entry: reply(id) }] })
    }
    raw.exec(`PRAGMA foreign_keys = OFF; UPDATE entries SET ${mutation} WHERE entry_id = 'a'`)
    const damaged = () =>
      raw.prepare("SELECT json, json_zstd FROM entries WHERE entry_id = 'a'").get()
    const before = damaged()
    expect(legacy.compactEntryBatch(1)).toMatchObject({ scanned: 1, compressed: 0 })
    legacy.close()
    const db = ThreadDb.open(file, () => {})
    close.push(() => db.close())
    expect(db.compactEntryBatch(1)).toMatchObject({ sessionId: 'b', scanned: 2, compressed: 1 })
    expect(db.compactEntryBatch(1).status).toBe('vacuuming')
    expect(damaged()).toEqual(before)
  })

  it('skips a session id that cannot round-trip through UTF-8 in the preceding diff pass', () => {
    const { legacy, raw } = fixture()
    for (const id of ['a', 'b']) legacy.write(id, { head, entries: [] })
    raw.exec("UPDATE threads SET session_id = CAST(x'61ff' AS TEXT) WHERE session_id = 'a'")
    expect(legacy.nextSessionIds(null, 1)).toEqual(['b'])
    expect(legacy.nextSessionIds('a', 1)).toEqual(['b'])
  })

  it('keeps damaged KTGZ data intact when the earlier diff pass runs first', () => {
    const { legacy, raw, rows } = fixture()
    const text = 'a long line of text\n'.repeat(2000)
    const entry = edit('edit', text)
    legacy.write('s', { head, entries: [{ pos: 0, entry }] })
    expect(String(rows()[0]!.json)).toMatch(/^KTGZ:/)
    raw.exec("UPDATE entries SET json = json || '!trailing'")
    const before = rows()
    const result = legacy.compactToolDiffBatch('s', -1, 16, 0, compactStoredToolEntry)
    expect(result.compacted).toBe(0)
    expect(rows()).toEqual(before)
  })

  it('does not choose between conflicting text and binary tool payloads during maintenance', () => {
    const { file, raw, rows } = fixture()
    const db = ThreadDb.open(file, () => {}, Date.now, null, { entryFormat: 'zstd' })
    close.push(() => db.close())
    const entry = edit('edit', 'a long line of text\n'.repeat(2000))
    db.write('s', { head, entries: [{ pos: 0, entry }] })
    expect(rows()[0]!.json_zstd).toBeInstanceOf(Uint8Array)
    raw.prepare('UPDATE entries SET json = ?').run(JSON.stringify(edit('edit', 'other text')))
    const before = rows()
    db.compactToolDiffBatch('s', -1, 16, 0, compactStoredToolEntry)
    db.compactEntryBatch(16)
    expect(rows()[0]!.json).toBe(before[0]!.json)
    expect(rows()).toEqual(before)
  })

  it('allows the diff pass to finish when a tool position exceeds the safe range', () => {
    const { legacy, raw } = fixture()
    legacy.write('s', { head, entries: [{ pos: 0, entry: edit('a', 'line') }] })
    raw.exec('UPDATE entries SET pos = 9223372036854775807')
    const result = legacy.compactToolDiffBatch('s', -1, 16, 0, compactStoredToolEntry)
    expect(result.doneSession).toBe(true)
  })

  it('bounds the earlier diff pass on oversized plain and gzip tool rows', () => {
    const { legacy, raw, rows } = fixture()
    const text = 'a'.repeat(1_100_000)
    const entries = [edit('plain', text), edit('gzip', text), edit('small', 'line')].map(
      (entry, pos) => ({ pos, entry }),
    )
    legacy.write('s', { head, entries })
    raw.prepare('UPDATE entries SET json = ? WHERE pos = 0').run(JSON.stringify(entries[0]!.entry))
    expect(String(rows()[1]!.json)).toMatch(/^KTGZ:/)
    const visited: string[] = []
    legacy.compactToolDiffBatch('s', -1, 16, 0, (json) => {
      visited.push((JSON.parse(json) as ThreadEntry).id)
      return null
    })
    expect(visited).toEqual(['small'])
  })

  it('seeks by both key columns when resuming inside a long session', () => {
    const { legacy } = fixture()
    const connection = (legacy as unknown as { db: DatabaseSync }).db
    const prepare = vi.spyOn(connection, 'prepare')
    legacy.compactEntryBatch(1)
    const scan = prepare.mock.calls.find(([sql]) => sql.includes('FROM entries'))?.[0]
    prepare.mockRestore()
    expect(scan).toBeDefined()
    const plan = connection.prepare(`EXPLAIN QUERY PLAN ${scan}`).all()
    expect(plan.map((row) => row.detail).join(' ')).toContain('(session_id,pos)>(?,?)')
  })

  it('bounds the scan even when no rows qualify and yields after one large entry', () => {
    const { legacy, file } = fixture()
    const messages = [reply('a', 5), reply('b', 10), reply('c', 150_000), reply('d', 120_000)]
    legacy.write('s', { head, entries: messages.map((entry, pos) => ({ entry, pos })) })
    const db = ThreadDb.open(file, () => {}, Date.now, null, { entryFormat: 'zstd' })
    close.push(() => db.close())
    expect(db.compactEntryBatch(1)).toMatchObject({ pos: 0, compressed: 0 })
    expect(db.compactEntryBatch(1)).toMatchObject({ pos: 1, compressed: 0 })
    expect(db.compactEntryBatch(16)).toMatchObject({ pos: 2, compressed: 1, status: 'running' })
    expect(db.compactEntryBatch(16)).toMatchObject({ pos: 3, compressed: 2 })
    expect(db.page('s', null)?.entries).toEqual(messages)
  })

  it('yields behind a pinned WAL and resumes without needing a restart', async () => {
    const { legacy, raw, rows, file } = fixture()
    legacy.write('s', { head, entries: [{ pos: 0, entry: reply('a') }] })
    legacy.maintenanceSet(DIFF_COMPACTION_STATE_KEY, '{"status":"done"}')
    const db = ThreadDb.open(file, () => {}, Date.now, null, { entryFormat: 'zstd' })
    close.push(() => db.close())
    raw.exec('BEGIN; SELECT count(*) FROM entries')
    legacy.write('s', {
      head,
      entries: [],
      blobs: [{ hash: 'b'.repeat(64), mime: 'image/png', data: Buffer.alloc(9 * 1024 * 1024) }],
    })
    expect(db.foldWal()).toBe(false)
    const blocked = Promise.withResolvers<void>()
    const fold = db.foldWal.bind(db)
    db.foldWal = () => {
      const folded = fold()
      if (!folded) blocked.resolve()
      return folded
    }
    const { promise, resolve } = Promise.withResolvers<void>()
    const compactor = new DiffCompactor(db, () => {}, {
      startDelayMs: 0,
      sliceRestMs: 0,
      retryMs: 10,
      onIdle: resolve,
    })
    close.push(() => compactor.stop())
    compactor.start()
    await blocked.promise
    expect(db.maintenanceGet(ENTRY_COMPACTION_KEY)).toBeNull()
    raw.exec('COMMIT')
    await promise
    expect(rows()[0]!.json_zstd).toBeInstanceOf(Uint8Array)
  })

  it('commits one slice at a time, resumes after close and can restore one row verbatim', async () => {
    const { legacy, file, raw, rows } = fixture()
    for (const id of ['a', 'b']) {
      legacy.write(id, { head, entries: [{ pos: 0, entry: reply('same-id') }] })
    }
    const original = JSON.stringify(reply('same-id'), null, 2)
    raw.prepare("UPDATE entries SET json = ? WHERE session_id = 'a'").run(original)
    legacy.close()
    const db = ThreadDb.open(file, () => {}, Date.now, null, { entryFormat: 'zstd' })
    close.push(() => db.close())
    expect(db.compactEntryBatch(1)).toMatchObject({ status: 'running', scanned: 1, compressed: 1 })
    expect(rows().map((row) => row.json_zstd !== null)).toEqual([true, false])
    db.close(false)
    await runWriter(file)
    expect(rows().map((row) => row.json_zstd !== null)).toEqual([true, true])
    const again = ThreadDb.open(file, () => {})
    close.push(() => again.close())
    const second = rows()[1]
    expect(again.restoreEntryJson('a', 'same-id')).toBe(true)
    expect(again.restoreEntryJson('a', 'same-id')).toBe(false)
    expect(rows()[0]).toMatchObject({ json: original, json_zstd: null })
    expect(rows()[1]).toEqual(second)
    await runWriter(file)
    expect(rows()[0]!.json).toBe(original)
  })

  it('rolls back the data and cursor together on SQLITE_FULL and can retry', () => {
    const { legacy, file, raw, rows } = fixture()
    legacy.write('s', { head, entries: [{ pos: 0, entry: reply('a') }] })
    legacy.close()
    const db = ThreadDb.open(file, () => {}, Date.now, null, { entryFormat: 'zstd' })
    close.push(() => db.close())
    const connection = (db as unknown as { db: DatabaseSync }).db
    const pages = Number(connection.prepare('PRAGMA page_count').get()!.page_count)
    const before = rows()
    connection.exec(`
      PRAGMA max_page_count = ${pages};
      CREATE TEMP TRIGGER out_of_space BEFORE INSERT ON maintenance_state
      BEGIN
        UPDATE entries SET json = hex(zeroblob(500000));
      END;
    `)
    expect(() => db.compactEntryBatch(1)).toThrow(expect.objectContaining({ code: 'full' }))
    expect(rows()).toEqual(before)
    expect(raw.prepare('SELECT count(*) AS n FROM maintenance_state').get()!.n).toBe(0)
    connection.exec('DROP TRIGGER out_of_space; PRAGMA max_page_count = 1000000')
    expect(db.compactEntryBatch(1)).toMatchObject({ compressed: 1 })
    expect(db.page('s', null)?.entries).toEqual([reply('a')])
  })

  it('skips invalid data and oversized frames and preserves references when cleanup is uncertain', async () => {
    const { legacy, raw, file, rows } = fixture()
    const hash = 'a'.repeat(64)
    const image: ThreadEntry = {
      id: 'image',
      kind: 'agent',
      markdown: 'line'.repeat(1500),
      streaming: false,
      attachments: [{ kind: 'image', mimeType: 'image/png', blob: hash }],
    }
    legacy.write('s', {
      head,
      entries: [image, reply('bad'), reply('huge', 1_000_000)].map((entry, pos) => ({
        entry,
        pos,
      })),
      setAside: [{ pos: 4, entry: { ...image, id: 'aside' } }],
      blobs: [{ hash, mime: 'image/png', data: Uint8Array.of(1, 2, 3) }],
    })
    raw.exec("UPDATE entries SET json = 'KTGZ:broken' WHERE pos = 1")
    const before = rows()
    await runWriter(file)
    expect(rows()[0]!.json_zstd).toBeInstanceOf(Uint8Array)
    expect(rows().slice(1)).toEqual(before.slice(1))
    expect(legacy.entry('s', 'image')?.entry).toEqual(image)
    raw.exec("UPDATE entries SET json_zstd = x'01' WHERE pos = 0")
    legacy.write('s', { head, entries: [], setAside: [] })
    expect(legacy.blob('s', hash)?.data).toEqual(Uint8Array.of(1, 2, 3))
    expect(legacy.restoreEntryJson('s', 'image')).toBe(false)
  })
})
