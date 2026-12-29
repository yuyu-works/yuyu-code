import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { generateUuidV4, type TeamRemovalReceipt } from '@shared/teams'
import * as files from '../json-file'
import { RemovalReceipts } from './receipts'

let userData: string
let file: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'yuyu-task-receipts-'))
  file = join(userData, 'team-removal-receipts.json')
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(userData, { recursive: true, force: true })
})

function pending(): TeamRemovalReceipt {
  return { previewId: generateUuidV4(), of: 'server', status: 'interrupted' }
}

const report = { deleted: 2, kept: 1, unknown: 1, records: 1 }

it('keeps interrupted and final results across restarts until acknowledged', async () => {
  const entry = pending()
  await new RemovalReceipts(userData).put(entry)
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  const reopened = new RemovalReceipts(userData)
  expect(await reopened.list()).toEqual([entry])
  const final = { ...entry, status: 'done' as const, report: { ...report, trashFailed: 2 } }
  await reopened.put(final)
  expect(await new RemovalReceipts(userData).list()).toEqual([final])
  await reopened.ack(entry.previewId)
  expect(existsSync(file)).toBe(false)
  expect(await new RemovalReceipts(userData).list()).toEqual([])
})

it('serializes reads, confirmations and acknowledgements of the same file', async () => {
  const first = new RemovalReceipts(userData)
  const second = new RemovalReceipts(userData)
  const a = pending()
  const b = pending()
  const c = pending()
  const [, , during] = await Promise.all([
    first.put(a),
    second.put(b),
    first.list(),
    second.ack(a.previewId),
    first.put(c),
  ])
  expect(during).toEqual([a, b])
  expect(await second.list()).toEqual([b, c])
})

it('keeps only the last twenty distinct results and isolates the in-memory store', async () => {
  const store = new RemovalReceipts()
  const all = Array.from({ length: 21 }, pending)
  await Promise.all(all.map((entry) => store.put(entry)))
  expect(await store.list()).toEqual(all.slice(1))
  const latest = { ...all[1]!, status: 'cleanupPending' as const, report }
  await store.put(latest)
  const read = await store.list()
  read.at(-1)!.report!.deleted = 0
  expect(await store.list()).toEqual([...all.slice(2), latest])
  expect(await new RemovalReceipts().list()).toEqual([])
  expect(existsSync(file)).toBe(false)
})

it('drops invalid rows and never copies extra fields from disk or the caller', async () => {
  const store = new RemovalReceipts(userData)
  const entry = { ...pending(), status: 'done' as const, report }
  const extra = { ...entry, teamId: 'private', report: { ...report, path: 'private' } }
  const rows = [
    null,
    { ...pending(), previewId: 'private' },
    { ...pending(), status: 'invalid' },
    { ...pending(), of: 'invalid' },
    { ...entry, previewId: generateUuidV4(), report: { ...report, kept: -1 } },
    { ...entry, previewId: generateUuidV4(), report: { ...report, unknown: '1' } },
    { ...entry, previewId: generateUuidV4(), report: { ...report, trashFailed: -1 } },
    extra,
  ]
  writeFileSync(file, JSON.stringify(rows))
  expect(await store.list()).toEqual([entry])
  await store.put(extra)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([entry])
})

it('recovers from invalid JSON and keeps the last result after a write error', async () => {
  const store = new RemovalReceipts(userData)
  writeFileSync(file, '{')
  expect(await store.list()).toEqual([])
  const entry = pending()
  await store.put(entry)
  vi.spyOn(files, 'writeFileAtomic').mockRejectedValueOnce(new Error('disk full'))
  await expect(store.put({ ...entry, status: 'done' })).rejects.toThrow('disk full')
  expect(await store.list()).toEqual([entry])
  await store.ack(entry.previewId)
  expect(await store.list()).toEqual([])
})
