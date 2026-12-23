import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DamagedKind } from '../damaged-records'
import { corruptName, type DamagedFile } from '../storage'
import { tempFolder } from '../testing/temp'
import { BotStorage } from './storage'

const AT = Date.UTC(2026, 9, 20, 12, 0, 0)

let dir: string
let state: string
let told: ({ kind: DamagedKind } & DamagedFile)[]
/** Whether what did not read could be written down. */
let written: boolean

beforeEach(async () => {
  dir = await tempFolder('kettu-bot-storage-')
  state = path.join(dir, 'state')
  told = []
  written = true
  await mkdir(state, { recursive: true })
})

const open = (): BotStorage =>
  new BotStorage(dir, () => {}, {
    now: () => AT,
    onDamaged: async (kind, damaged) => {
      told.push({ kind, ...damaged })
      return written
    },
  })

const request = (id: string): Record<string, unknown> => ({
  id,
  botId: 'bot-builder1',
  title: 'Fix the build',
  prompt: 'Fix the build.',
  projectPath: '/repo',
  projectName: 'repo',
  agentId: 'claude-code',
  status: 'completed',
  sessionId: `session-${id}`,
})

const handoff = (id: string): Record<string, unknown> => ({
  id,
  botId: 'bot-builder1',
  sourceSessionId: 'session-main',
  entryId: `entry-${id}`,
  phase: 'waiting_requests',
  prompt: 'Look at the build.',
})

const ended = (id: string): Record<string, unknown> => ({
  id,
  toBotId: 'bot-builder1',
  fromSessionId: 'session-main',
  title: 'Look at the build',
  status: 'completed',
  createdAt: 1,
  endedAt: 2,
})

describe('the dispatch ledger', () => {
  it('reads the requests beside a damaged one and keeps the ledger as it was', async () => {
    const storage = open()
    const damaged = { ...request('r2'), prompt: null }
    const text = JSON.stringify({ version: 1, requests: [request('r1'), damaged, request('r3')] })
    await writeFile(storage.requestsFile, text)
    const requests = await storage.loadRequests()
    expect(requests.map((r) => r.id)).toEqual(['r1', 'r3'])
    const backup = corruptName(storage.requestsFile, AT)
    expect(told).toEqual([{ kind: 'bot-requests', backup, records: [damaged] }])

    await storage.saveRequests(requests.slice(0, 1))
    expect(await readFile(backup, 'utf8')).toBe(text)
    expect((await open().loadRequests()).map((r) => r.id)).toEqual(['r1'])
    expect(told).toHaveLength(1)
  })

  it.each(['', '{ not json', '{"version":1}', 'null'])(
    'keeps a ledger that gives nothing at all: %j',
    async (text) => {
      const storage = open()
      await writeFile(storage.requestsFile, text)
      expect(await storage.loadRequests()).toEqual([])
      const backup = corruptName(storage.requestsFile, AT)
      expect(told).toEqual([{ kind: 'bot-requests', backup, records: null }])
      await storage.saveRequests([])
      expect(await readFile(backup, 'utf8')).toBe(text)
      expect(await open().loadRequests()).toEqual([])
      expect(told).toHaveLength(1)
    },
  )

  it('is not written over while it cannot be kept', async () => {
    const storage = open()
    await writeFile(storage.requestsFile, '{ not json')
    const backup = corruptName(storage.requestsFile, AT)
    await mkdir(backup)
    expect(await storage.loadRequests()).toEqual([])
    await expect(storage.saveRequests([])).rejects.toThrow()
    expect(await readFile(storage.requestsFile, 'utf8')).toBe('{ not json')
    await rm(backup, { recursive: true })
    await storage.saveRequests([])
    expect(await readFile(backup, 'utf8')).toBe('{ not json')
  })

  it('is not written over until it is written down what did not read', async () => {
    const storage = open()
    const damaged = { ...request('r2'), prompt: null }
    const text = JSON.stringify({ version: 1, requests: [request('r1'), damaged] })
    await writeFile(storage.requestsFile, text)
    written = false
    const requests = await storage.loadRequests()
    await expect(storage.saveRequests(requests)).rejects.toThrow()
    expect(await readFile(storage.requestsFile, 'utf8')).toBe(text)
    written = true
    await storage.saveRequests(requests)
    expect(await readFile(corruptName(storage.requestsFile, AT), 'utf8')).toBe(text)
    expect((await open().loadRequests()).map((r) => r.id)).toEqual(['r1'])
  })

  it('leaves a ledger that reads alone', async () => {
    const storage = open()
    expect(await storage.loadRequests()).toEqual([])
    const text = JSON.stringify({ version: 1, requests: [request('r1')] })
    await writeFile(storage.requestsFile, text)
    expect(await storage.loadRequests()).toHaveLength(1)
    expect(await readFile(storage.requestsFile, 'utf8')).toBe(text)
    expect(await readdir(state)).toEqual([path.basename(storage.requestsFile)])
    expect(told).toEqual([])
  })
})

describe('the hand-off ledger', () => {
  it('reads the hand-offs beside damaged ones and keeps the ledger as it was', async () => {
    const storage = open()
    const outcome = { id: 'c1', botId: 'bot-builder1', title: 'Child', status: 'completed' }
    const text = JSON.stringify({
      version: 1,
      handoffs: [handoff('h1'), { id: 'h2' }],
      history: [7, ended('h3')],
      requestChildHandoffs: { r1: [{ id: 'c2' }, outcome], r2: 'lost' },
    })
    await writeFile(storage.handoffsFile, text)
    const ledger = await storage.loadHandoffLedger()
    expect(ledger.handoffs.map((h) => h.id)).toEqual(['h1'])
    expect(ledger.history.map((h) => h.id)).toEqual(['h3'])
    expect(ledger.requestChildHandoffs).toEqual({ r1: [{ ...outcome, summary: null }] })
    const backup = corruptName(storage.handoffsFile, AT)
    const records = [{ id: 'h2' }, 7, { id: 'c2' }, 'lost']
    expect(told).toEqual([{ kind: 'bot-handoffs', backup, records }])

    await storage.saveHandoffs([])
    expect(await readFile(backup, 'utf8')).toBe(text)
    expect((await open().loadHandoffLedger()).handoffs).toEqual([])
    expect(told).toHaveLength(1)
  })

  it('keeps a ledger that gives nothing at all', async () => {
    const storage = open()
    await writeFile(storage.handoffsFile, '{ not json')
    expect(await storage.loadHandoffs()).toEqual([])
    const backup = corruptName(storage.handoffsFile, AT)
    expect(told).toEqual([{ kind: 'bot-handoffs', backup, records: null }])
    await storage.saveHandoffs([])
    expect(await readFile(backup, 'utf8')).toBe('{ not json')
  })

  it('takes a ledger from before hand-offs were kept once they ended', async () => {
    const storage = open()
    await writeFile(storage.handoffsFile, JSON.stringify({ version: 1, handoffs: [handoff('h1')] }))
    expect(await storage.loadHandoffs()).toHaveLength(1)
    expect(await readdir(state)).toEqual([path.basename(storage.handoffsFile)])
    expect(told).toEqual([])
  })
})
