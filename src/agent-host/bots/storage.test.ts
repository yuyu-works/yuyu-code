import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botChats, type BotChat, type BotRequest } from '@shared/bots'
import type { BotToolItem } from '@shared/bot-tools'
import { blockFileWrites, clearBlockedFileWrites } from '../../main/testing/block-write'
import { tempFolder } from '../testing/temp'
import { UnreadableEntries } from '../unreadable'
import { localBotRecords } from './bot-records'
import { collectMoveFiles } from './move-files'
import type { BotRecordStore } from './records/calls'
import { BOT_RECORDS_FILE, BOT_RECORDS_VERSION, BotRecordsError } from './records/db'
import { noteInterruptedWait, noteTurnEnd, requestTimes } from './request-times'
import { BotStorage } from './storage'

const BOT = 'bot-aabbcc112233'
const stores: BotStorage[] = []

afterEach(async () => {
  clearBlockedFileWrites()
  vi.restoreAllMocks()
  for (const store of stores.splice(0)) await store.close()
})

/** A store whose database takes no calls while `down` is set. */
function flakyRecords(dir: string): BotRecordStore & { down: boolean } {
  const real = localBotRecords(dir, () => {})
  return {
    down: false,
    async call(name, params) {
      if (this.down) throw new Error('disk full')
      return real.call(name, params)
    },
    close: () => real.close!(),
  }
}

function openStorage(dir: string, records?: BotRecordStore): BotStorage {
  const store = new BotStorage(dir, () => {}, records ? { records } : undefined)
  stores.push(store)
  return store
}

const chat = (n: number, over: Partial<BotChat> = {}): BotChat => ({
  id: `chat-${n}`,
  kind: 'user',
  sessionId: `s-${n}`,
  title: `Chat ${n}`,
  archived: false,
  createdAt: n,
  updatedAt: n,
  ...over,
})

const botFile = (dir: string) => path.join(dir, 'bots', BOT, 'bot.json')
const requestsFile = (dir: string) => path.join(dir, 'state', 'bots-requests.json')

/** A Bot as a version from before the database saved it, with all its chats in its file. */
function writeOlderBot(dir: string, chats: readonly BotChat[]): void {
  mkdirSync(path.dirname(botFile(dir)), { recursive: true })
  writeFileSync(
    botFile(dir),
    JSON.stringify({
      id: BOT,
      name: 'Dev',
      handle: 'dev',
      description: '',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      mainSessionId: null,
      paused: false,
      limits: {},
      limitsVersion: 1,
      createdAt: 1,
      updatedAt: 1,
      chats,
    }),
  )
}

const request = (n: number, over: Partial<BotRequest> = {}): BotRequest =>
  ({
    id: `req-${n}`,
    botId: BOT,
    title: `Work ${n}`,
    prompt: 'Do it',
    source: { kind: 'main' },
    agentId: 'claude-code',
    model: null,
    targetHostId: null,
    targetHostName: 'This computer',
    targetPlatform: 'darwin',
    projectPath: '/work/app',
    projectName: 'app',
    sessionId: `w-${n}`,
    status: 'delivered',
    createdAt: n,
    updatedAt: n,
    startedAt: n,
    endedAt: n,
    archivedAt: null,
    ...over,
  }) as BotRequest

function writeOlderRequests(dir: string, requests: readonly unknown[]): void {
  mkdirSync(path.dirname(requestsFile(dir)), { recursive: true })
  writeFileSync(requestsFile(dir), JSON.stringify({ version: 1, requests }))
}

const fileChats = (dir: string): string[] =>
  (JSON.parse(readFileSync(botFile(dir), 'utf8')) as { chats: BotChat[] }).chats.map(({ id }) => id)

it('rejects a file over the remaining move budget before opening it', async () => {
  const dir = await tempFolder('yuyu-bot-storage-')
  writeFileSync(path.join(dir, 'a.txt'), 'ab')
  writeFileSync(path.join(dir, 'b.txt'), 'cd', { mode: 0 })
  const budget = { left: 3 }
  await expect(collectMoveFiles(dir, budget)).rejects.toThrow(/larger than/)
  expect(budget.left).toBe(1)
})

describe('chats of a Bot saved before the database', () => {
  const many = Array.from({ length: 600 }, (_, n) => chat(n + 1))

  it('move over whole, and the file keeps only the latest from the next save on', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderBot(dir, many)
    const [stored] = await openStorage(dir).loadAllBots()
    expect(new Set(stored!.bot.chats!.map(({ id }) => id)).size).toBe(600)
    expect(fileChats(dir)).toHaveLength(600)

    await stores[0]!.saveBotConfig(stored!.bot)
    expect(fileChats(dir).length).toBeLessThan(20)
    const [again] = await openStorage(dir).loadAllBots()
    expect(again!.bot.chats).toEqual(stored!.bot.chats)
  })

  it('stay in the file while the database fails, and move once it works', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderBot(dir, many)
    const records = flakyRecords(dir)
    records.down = true
    const store = openStorage(dir, records)
    const [stored] = await store.loadAllBots()
    expect(stored!.bot.chats).toHaveLength(600)
    await store.saveBotConfig(stored!.bot)
    expect(fileChats(dir)).toHaveLength(600)

    records.down = false
    await store.saveBotConfig(stored!.bot)
    expect(fileChats(dir).length).toBeLessThan(20)
    const [again] = await openStorage(dir).loadAllBots()
    expect(again!.bot.chats).toHaveLength(600)
  })

  it('leave out only the ones that do not read', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderBot(dir, [chat(1), { id: 7 } as unknown as BotChat, chat(2)])
    const [stored] = await openStorage(dir).loadAllBots()
    expect(
      botChats(stored!.bot)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['chat-1', 'chat-2'])
  })

  it('go on from what an older version did after a downgrade', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderBot(dir, many)
    const store = openStorage(dir)
    const [stored] = await store.loadAllBots()
    await store.saveBotConfig(stored!.bot)
    await store.leaveForOlder([stored!.bot], [], new Set())
    const left = fileChats(dir)
    expect(left).toHaveLength(500)
    expect(left).toContain('chat-600')
    expect(left).not.toContain('chat-50')

    // The older version renames one chat and adds another; it knows nothing of the database.
    const kept = many.slice(-500).map((item) => ({ ...item }))
    kept[0] = { ...kept[0]!, title: 'Renamed', updatedAt: 9_000 }
    writeOlderBot(dir, [...kept, chat(601, { updatedAt: 9_001 })])
    const [back] = await openStorage(dir).loadAllBots()
    expect(back!.bot.chats).toHaveLength(601)
    expect(back!.bot.chats!.find(({ id }) => id === kept[0]!.id)?.title).toBe('Renamed')
  })
})

describe('an external Bot', () => {
  const save = (dir: string, agentId: string, external?: object): void => {
    writeOlderBot(dir, [chat(1), { ...chat(2), external: { id: 'talk-1' } } as BotChat])
    const saved = JSON.parse(readFileSync(botFile(dir), 'utf8')) as object
    writeFileSync(botFile(dir), JSON.stringify({ ...saved, agentId, external }))
  }

  it('leaves hosted accounts on disk without activating them as local Bots', async () => {
    for (const account of [undefined, { provider: 'muse', receiveOff: true }]) {
      const dir = await tempFolder('yuyu-bot-storage-')
      save(dir, 'external~muse-0123456789ab', account)
      const before = readFileSync(botFile(dir), 'utf8')
      expect(await openStorage(dir).loadAllBots()).toEqual([])
      expect(readFileSync(botFile(dir), 'utf8')).toEqual(before)
    }
  })

  it('does not bind an external account to a local agent', async () => {
    const dir = await tempFolder('yuyu-bot-storage-')
    save(dir, 'claude-code', { provider: 'muse' })
    expect(await openStorage(dir).loadAllBots()).toEqual([])
  })
})

describe('requests saved before the database', () => {
  it('move over and their file goes', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderRequests(dir, [request(1), request(2, { status: 'running', endedAt: null })])
    const loaded = await openStorage(dir).loadRequests()
    expect(loaded.map(({ id }) => id).sort()).toEqual(['req-1', 'req-2'])
    expect(existsSync(requestsFile(dir))).toBe(false)
    const again = await openStorage(dir).loadRequests()
    expect(again.map(({ id }) => id).sort()).toEqual(['req-1', 'req-2'])
  })

  it('keep their file aside when part of it does not read', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderRequests(dir, [request(1), { id: 'broken' }])
    const loaded = await openStorage(dir).loadRequests()
    expect(loaded.map(({ id }) => id)).toEqual(['req-1'])
    expect(existsSync(requestsFile(dir))).toBe(false)
    const aside = readdirSync(path.join(dir, 'state')).find((name) => name.includes('.corrupt-'))
    expect(readFileSync(path.join(dir, 'state', aside!), 'utf8')).toContain('broken')
  })

  it('leave the file as it was when the move fails, and try again on the next start', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderRequests(dir, [request(1), request(2)])
    const before = readFileSync(requestsFile(dir), 'utf8')
    const records = flakyRecords(dir)
    records.down = true
    const loaded = await openStorage(dir, records).loadRequests()
    expect(loaded).toHaveLength(2)
    expect(readFileSync(requestsFile(dir), 'utf8')).toBe(before)

    const again = await openStorage(dir).loadRequests()
    expect(again).toHaveLength(2)
    expect(existsSync(requestsFile(dir))).toBe(false)
  })

  it.each(['unavailable', 'newer schema', 'first read only'])(
    'starts from the fallback with an unreadable deletion list (%s)',
    async (failure) => {
      const dir = await tempFolder('kettu-bot-storage-')
      const store = openStorage(dir)
      const [removed, kept, extra] = [request(1), request(2), request(3)] as const
      await store.saveRequests([removed, kept])
      // Stop after the deletion commits, before the old file can be removed.
      await store.records.saveRequests([kept], [removed.id])
      await store.close()
      writeOlderRequests(dir, [removed, kept, extra])
      const original = readFileSync(requestsFile(dir), 'utf8')
      const file = path.join(dir, 'state', BOT_RECORDS_FILE)
      const version = (value: number) => {
        const db = new DatabaseSync(file)
        db.exec(`PRAGMA user_version = ${value}`)
        db.close()
      }
      const records = flakyRecords(dir)
      if (failure === 'newer schema') version(BOT_RECORDS_VERSION + 1)
      records.down = failure === 'unavailable'
      const offline = openStorage(dir, records)
      if (failure === 'first read only') {
        vi.spyOn(offline.records, 'deletedRequests').mockResolvedValueOnce(null)
      }
      const loaded = await offline.loadRequests()
      expect(loaded).toMatchObject([removed, kept, extra])
      expect(readFileSync(requestsFile(dir), 'utf8')).toBe(original)
      await offline.saveRequests(loaded)
      await offline.close()
      if (failure === 'newer schema') version(BOT_RECORDS_VERSION)
      const next = openStorage(dir)
      expect((await next.loadRequests()).map(({ id }) => id).sort()).toEqual([kept.id, extra.id])
      expect(existsSync(requestsFile(dir))).toBe(false)
    },
  )

  it.each(['before', 'failed', 'after'])(
    'never requeues completed fallback work when deletion stops %s commit',
    async (cut) => {
      const dir = await tempFolder('kettu-bot-storage-')
      const records = flakyRecords(dir)
      const store = openStorage(dir, records)
      const queued = request(1, { status: 'queued', startedAt: null, endedAt: null })
      const done = request(1, { updatedAt: 20, endedAt: 20, summary: 'Done' })
      await store.saveRequests([queued])
      records.down = true
      expect(await store.saveRequests([done])).toBe(false)
      records.down = cut === 'failed'
      if (cut === 'failed') {
        expect(await store.saveRequests([], [done.id])).toBe(false)
      } else {
        const commit = store.records.saveRequests.bind(store.records)
        vi.spyOn(store.records, 'saveRequests').mockImplementationOnce(async (...args) => {
          if (cut === 'after') await commit(...args)
          throw new Error('Stopped')
        })
        await expect(store.saveRequests([], [done.id])).rejects.toThrow('Stopped')
      }
      await store.close()
      for (let i = 0; i < 2; i++) {
        const next = openStorage(dir)
        expect(await next.loadRequests()).toMatchObject(cut === 'after' ? [] : [done])
        await next.close()
      }
    },
  )

  it('keeps unrelated writes when the fallback cannot drop deleted work', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const records = flakyRecords(dir)
    const store = openStorage(dir, records)
    const removed = request(1)
    const kept = request(2)
    await store.saveRequests([removed, kept])
    records.down = true
    expect(await store.saveRequests([removed, { ...kept, title: 'Pending' }])).toBe(false)
    records.down = false
    const file = store.requests as unknown as { dropFile(): Promise<void> }
    vi.spyOn(file, 'dropFile').mockRejectedValueOnce(new Error('blocked removal'))
    const updated = { ...kept, title: 'Saved', updatedAt: 50 }
    await expect(store.saveRequests([updated], [removed.id])).rejects.toThrow('blocked removal')
    expect(await store.records.requests([kept.id])).toMatchObject([updated])
    expect(await store.records.requests([removed.id])).toHaveLength(0)
    await store.close()
    expect(await openStorage(dir).loadRequests()).toMatchObject([updated])
  })

  it('repeat a move that stopped before the file went without losing a later change', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderRequests(dir, [request(1), request(2)])
    const store = openStorage(dir)
    await store.loadRequests()
    await store.saveRequests([request(1, { title: 'Later', updatedAt: 50 })])
    await store.close()

    writeOlderRequests(dir, [request(1), request(2)])
    const loaded = await openStorage(dir).loadRequests()
    expect(loaded.find(({ id }) => id === 'req-1')?.title).toBe('Later')
  })

  it.each(['fallback', 'changed', 'legacy', 'reused'])(
    'recovers an equal-time correction only against the original database row (%s)',
    async (kind) => {
      const dir = await tempFolder('kettu-bot-storage-')
      const records = flakyRecords(dir)
      const store = openStorage(dir, records)
      const running = request(1, { status: 'running', endedAt: null, updatedAt: 200 })
      const restored = request(1, { summary: 'Original result', endedAt: 100, updatedAt: 200 })
      const other = request(2, { updatedAt: 200 })
      expect(await store.saveRequests([running, other])).toBe(true)
      if (kind === 'legacy') {
        writeOlderRequests(dir, [restored, other])
      } else {
        records.down = true
        expect(await store.saveRequests([restored, other])).toBe(false)
        records.down = false
        await store.leaveForOlder([], [restored, other], new Set())
      }
      expect(JSON.parse(readFileSync(requestsFile(dir), 'utf8'))).toMatchObject({
        requests: [restored, other],
      })
      await store.close()
      const changed =
        kind === 'reused'
          ? request(1, { title: 'New work', createdAt: 50, updatedAt: 60 })
          : { ...running, title: 'Changed after fallback' }
      const independent = { ...other, title: 'Independent edit' }
      const writer = openStorage(dir)
      if (kind === 'reused') await writer.saveRequests([], [running.id])
      await writer.saveRequests(
        kind === 'changed' || kind === 'reused' ? [changed, independent] : [independent],
      )
      await writer.close()
      const expected = kind === 'fallback' ? restored : kind === 'legacy' ? running : changed
      for (let i = 0; i < 2; i++) {
        const next = openStorage(dir)
        const loaded = await next.loadRequests()
        expect.soft(loaded.find((r) => r.id === expected.id)).toMatchObject(expected)
        expect.soft(loaded.find((r) => r.id === independent.id)).toMatchObject(independent)
        await next.close()
      }
    },
  )

  it('leaves unchanged turn times alone after another lookup', async () => {
    const store = openStorage(await tempFolder('kettu-bot-storage-'))
    const remote = request(1, { targetHostId: 'devbox' })
    noteTurnEnd(remote, 100)
    await store.saveRequests([remote])
    const [loaded] = await store.records.requests([remote.id])
    await store.records.requests([remote.id])
    expect(store.records.isRequestSaved(loaded!)).toBe(true)
    noteTurnEnd(loaded!, 101)
    expect(store.records.isRequestSaved(loaded!)).toBe(false)
  })

  it('keeps turn times private and recovers an equal-time change through the fallback file', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const records = flakyRecords(dir)
    const store = openStorage(dir, records)
    const waiting = request(1, {
      status: 'waiting_user',
      interruptions: 4,
      updatedAt: 200,
      endedAt: null,
    })
    const remote = request(2, { targetHostId: 'devbox', endedAt: 130, updatedAt: 200 })
    expect(await store.saveRequests([waiting, remote])).toBe(true)
    noteInterruptedWait(waiting, 150, 180)
    noteTurnEnd(remote, 100)
    for (const work of [waiting, remote]) {
      expect(store.records.isRequestSaved(work)).toBe(false)
      expect(JSON.parse(JSON.stringify(work))).not.toHaveProperty('requestTimes')
      expect(requestTimes(structuredClone(work))).toBeUndefined()
    }
    records.down = true
    expect(await store.saveRequests([waiting, remote])).toBe(false)
    await store.close()
    for (let i = 0; i < 2; i++) {
      const next = openStorage(dir)
      const loaded = await next.loadRequests()
      expect(requestTimes(loaded.find((r) => r.id === waiting.id)!)).toEqual({
        wait: { since: 150, priorTurnEndedAt: 180 },
      })
      expect(requestTimes(loaded.find((r) => r.id === remote.id)!)).toEqual({
        remoteTurnEndedAt: 100,
      })
      await next.close()
    }
  })

  it('reads older requests without inventing turn times from the home clock', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const remote = request(1, { targetHostId: 'devbox', remoteResumedAt: 95, endedAt: 130 })
    const waiting = request(2, { status: 'waiting_user', interruptions: 4, updatedAt: 200 })
    writeOlderRequests(dir, [
      remote,
      { ...waiting, requestTimes: { wait: { since: '150' }, remoteTurnEndedAt: -1 } },
    ])
    const loaded = await openStorage(dir).loadRequests()
    expect(loaded).toHaveLength(2)
    for (const work of loaded) expect(requestTimes(work)).toBeUndefined()
  })

  it('leave the newest and the open ones for an older version, whose texts come back whole', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const prompt = 'long '.repeat(4_000)
    const all = Array.from({ length: 700 }, (_, n) => request(n + 1, { prompt }))
    all[0] = request(1, { prompt, status: 'running', endedAt: null })
    const store = openStorage(dir)
    await store.saveRequests(all)
    await store.leaveForOlder([], [all[0]!], new Set())
    const left = JSON.parse(readFileSync(requestsFile(dir), 'utf8')) as { requests: BotRequest[] }
    expect(left.requests).toHaveLength(500)
    expect(left.requests.some(({ id }) => id === 'req-1')).toBe(true)
    await store.close()

    const again = openStorage(dir)
    await again.loadRequests()
    const page = await again.requests.requestPage(BOT, null, 100)
    expect(page!.requests.every((item) => item.prompt === prompt)).toBe(true)
    expect((await again.records.allRequests(BOT))!.requests).toHaveLength(700)
  })
})

describe("a Bot's own skills and servers", () => {
  const pdf: BotToolItem = { kind: 'skill', id: 'a/b:pdf', name: 'pdf', source: 'catalog' }
  const patch = (dir: string, over: object): void => {
    const saved = JSON.parse(readFileSync(botFile(dir), 'utf8')) as object
    writeFileSync(botFile(dir), JSON.stringify({ ...saved, ...over }))
  }
  const read = async (dir: string) => (await openStorage(dir).loadAllBots())[0]!.bot

  it('are none for a Bot saved before them, whose older lists stay unread', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderBot(dir, [])
    patch(dir, { skills: ['pdf'], mcp: { mode: 'only', servers: ['exa'] } })
    const bot = await read(dir)
    expect(bot.id).toBe(BOT)
    expect([bot.ownTools, bot.installedTools]).toEqual([undefined, undefined])
  })

  it('are kept, without the entries that do not read or what an entry may not hold', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderBot(dir, [])
    const later = { kind: 'later', id: 'x', name: 'x', source: 'catalog' }
    patch(dir, { ownTools: [{ ...pdf, token: 'secret' }, later], installedTools: false })
    const bot = await read(dir)
    expect([bot.ownTools, bot.installedTools]).toEqual([[pdf], false])
  })
})

describe('Bot files that do not read whole', () => {
  const handoffsFile = (dir: string) => path.join(dir, 'state', 'bots-handoffs.json')
  const copiesOf = (dir: string, file: string): string[] =>
    readdirSync(path.join(dir, 'state'))
      .filter((name) => name.startsWith(`${path.basename(file)}.corrupt-`))
      .map((name) => readFileSync(path.join(dir, 'state', name), 'utf8'))
  const handoff = (n: number, over: object = {}) => ({
    id: `handoff-${n}`,
    botId: BOT,
    sourceSessionId: 's-1',
    entryId: `e-${n}`,
    prompt: 'Look',
    phase: 'awaiting_main',
    requestIds: [],
    createdAt: n,
    updatedAt: n,
    ...over,
  })
  const writeHandoffs = (dir: string, text: string): void => {
    mkdirSync(path.join(dir, 'state'), { recursive: true })
    writeFileSync(handoffsFile(dir), text)
  }

  it('keep a copy of the hand-offs, the others, and the one that did not read', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const later = handoff(2, { phase: 'later_phase' })
    const text = JSON.stringify({ version: 1, handoffs: [handoff(1), later, handoff(3)] })
    writeHandoffs(dir, text)
    const store = openStorage(dir)
    const { handoffs } = await store.loadHandoffLedger()
    expect(handoffs.map(({ id }) => id)).toEqual(['handoff-1', 'handoff-3'])
    await store.saveHandoffs(handoffs)
    expect(copiesOf(dir, handoffsFile(dir))).toEqual([text])
    expect(store.unreadable[1].notices()).toMatchObject([{ kind: 'botHandoffs', entries: 1 }])

    // As a version that knows the phase finds it.
    const kept = path.join(dir, 'state', 'bots-handoffs-unreadable.json')
    writeFileSync(kept, readFileSync(kept, 'utf8').replace('later_phase', 'waiting_requests'))
    const back = await openStorage(dir).loadHandoffs()
    expect(back.map(({ id }) => id).sort()).toEqual(['handoff-1', 'handoff-2', 'handoff-3'])
    expect(readFileSync(handoffsFile(dir), 'utf8')).toContain('handoff-2')
  })

  it('keep one copy of hand-offs that are not JSON', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeHandoffs(dir, '{"version":1,"hand')
    for (let run = 0; run < 2; run++) {
      expect(await openStorage(dir).loadHandoffs()).toEqual([])
    }
    await openStorage(dir).saveHandoffs([])
    expect(copiesOf(dir, handoffsFile(dir))).toEqual(['{"version":1,"hand'])
  })

  it('keep a copy of hand-offs whose child outcomes are no object, with the other lists', async () => {
    for (const damaged of [null, [], 'text', 7]) {
      const dir = await tempFolder('kettu-bot-storage-')
      const view = {
        id: 'ended-1',
        fromBotId: null,
        toBotId: BOT,
        fromSessionId: 's-1',
        title: 'Look',
        status: 'completed',
        createdAt: 1,
        endedAt: 2,
      }
      const text = JSON.stringify({
        version: 1,
        handoffs: [handoff(1)],
        history: [view],
        requestChildHandoffs: damaged,
      })
      writeHandoffs(dir, text)
      const store = openStorage(dir)
      const ledger = await store.loadHandoffLedger()
      expect(ledger.handoffs.map(({ id }) => id)).toEqual(['handoff-1'])
      expect(ledger.requestChildHandoffs).toEqual({})
      await store.saveHandoffs(ledger.handoffs, ledger.history, ledger.requestChildHandoffs)
      expect(copiesOf(dir, handoffsFile(dir))).toEqual([text])
      expect(store.unreadable[1].notices()).toMatchObject([{ kind: 'botHandoffs', entries: null }])
      // The other lists read as they do from a file without the damage.
      writeHandoffs(dir, JSON.stringify({ version: 1, handoffs: [handoff(1)], history: [view] }))
      const whole = await openStorage(dir).loadHandoffLedger()
      expect(ledger.history).toEqual(whole.history)
      expect(whole.history).toHaveLength(1)
    }
  })

  it('keep a copy of the requests before a database that takes none has them rewritten', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderRequests(dir, [request(1), { id: 'broken' }])
    const before = readFileSync(requestsFile(dir), 'utf8')
    const records = flakyRecords(dir)
    records.down = true
    const store = openStorage(dir, records)
    const loaded = await store.loadRequests()
    await store.saveRequests([...loaded, request(2)])
    expect(readFileSync(requestsFile(dir), 'utf8')).not.toContain('broken')
    expect(copiesOf(dir, requestsFile(dir))).toEqual([before])
    expect(store.unreadable[0].notices()).toMatchObject([{ kind: 'botRequests', entries: 1 }])
    expect(store.workUnread).toBe(true)
  })

  it.each(['', '{ not json', '{"version":1}', 'null'])(
    'keeps a requests ledger that gives nothing at all: %j',
    async (text) => {
      const dir = await tempFolder('kettu-bot-storage-')
      mkdirSync(path.dirname(requestsFile(dir)), { recursive: true })
      writeFileSync(requestsFile(dir), text)
      const store = openStorage(dir)
      expect(await store.loadRequests()).toEqual([])
      expect(copiesOf(dir, requestsFile(dir))).toEqual([text])
      expect(store.unreadable[0].notices()).toMatchObject([{ kind: 'botRequests', entries: null }])
      expect(store.workUnread).toBe(true)
    },
  )

  it('reads hand-offs beside mixed damaged lists and keeps the ledger as it was', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const outcome = { id: 'c1', botId: BOT, title: 'Child', status: 'completed' }
    const ended = {
      id: 'h3',
      fromBotId: null,
      toBotId: BOT,
      fromSessionId: 's-1',
      title: 'Look at the build',
      status: 'completed',
      createdAt: 1,
      endedAt: 2,
    }
    const text = JSON.stringify({
      version: 1,
      handoffs: [handoff(1), { id: 'h2' }],
      history: [7, ended],
      requestChildHandoffs: { r1: [{ id: 'c2' }, outcome], r2: 'lost' },
    })
    writeHandoffs(dir, text)
    const store = openStorage(dir)
    const ledger = await store.loadHandoffLedger()
    expect(ledger.handoffs.map((h) => h.id)).toEqual(['handoff-1'])
    expect(ledger.history.map((h) => h.id)).toEqual(['h3'])
    expect(ledger.requestChildHandoffs).toEqual({ r1: [{ ...outcome, summary: null }] })
    expect(copiesOf(dir, handoffsFile(dir))).toEqual([text])
    expect(store.workUnread).toBe(true)
  })

  it('takes a ledger from before hand-offs were kept once they ended', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeHandoffs(dir, JSON.stringify({ version: 1, handoffs: [handoff(1)] }))
    const store = openStorage(dir)
    const ledger = await store.loadHandoffLedger()
    expect(ledger.handoffs).toHaveLength(1)
    expect(ledger.history).toEqual([])
    expect(ledger.requestChildHandoffs).toEqual({})
    expect(copiesOf(dir, handoffsFile(dir))).toEqual([])
    expect(store.unreadable[1].notices()).toEqual([])
    expect(store.handoffsUnread).toBe(false)
  })

  it('leaves a hand-off ledger that reads alone without creating corrupt copies', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeHandoffs(dir, JSON.stringify({ version: 1, handoffs: [handoff(1)] }))
    const store = openStorage(dir)
    expect(await store.loadHandoffs()).toHaveLength(1)
    expect(copiesOf(dir, handoffsFile(dir))).toEqual([])
    expect(store.unreadable[1].notices()).toEqual([])
  })

  it('clears workUnread when loading a healthy requests ledger', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeOlderRequests(dir, [request(1)])
    const store = openStorage(dir)
    expect(await store.loadRequests()).toHaveLength(1)
    expect(copiesOf(dir, requestsFile(dir))).toEqual([])
    expect(store.workUnread).toBe(false)
  })

  it('requests ledger: is not written over until it is written down what did not read', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const text = JSON.stringify({ version: 1, requests: [request(1), { id: 'broken' }] })
    mkdirSync(path.dirname(requestsFile(dir)), { recursive: true })
    writeFileSync(requestsFile(dir), text)
    const stateFile = path.join(dir, 'state', 'bots-requests-unreadable.json')
    const unblock = blockFileWrites(stateFile)
    const store = openStorage(dir)
    const loaded = await store.loadRequests()
    expect(loaded.map((r) => r.id)).toEqual(['req-1'])
    expect(store.workUnread).toBe(true)
    expect(readFileSync(requestsFile(dir), 'utf8')).toBe(text)
    await store.saveRequests(loaded)
    expect(readFileSync(requestsFile(dir), 'utf8')).toBe(text)

    unblock()
    const recovered = openStorage(dir)
    expect((await recovered.loadRequests()).map((r) => r.id)).toEqual(['req-1'])
    expect(existsSync(requestsFile(dir))).toBe(false)
    expect(copiesOf(dir, requestsFile(dir))).toContain(text)

    // Whole-file damage also leaves the original untouched while unreadable state cannot write.
    const lostDir = await tempFolder('kettu-bot-storage-')
    mkdirSync(path.dirname(requestsFile(lostDir)), { recursive: true })
    writeFileSync(requestsFile(lostDir), '{ not json')
    const unblockLost = blockFileWrites(
      path.join(lostDir, 'state', 'bots-requests-unreadable.json'),
    )
    const lost = openStorage(lostDir)
    expect(await lost.loadRequests()).toEqual([])
    expect(lost.workUnread).toBe(true)
    expect(readFileSync(requestsFile(lostDir), 'utf8')).toBe('{ not json')
    unblockLost()

    // Corrupt unreadable state file itself leaves the requests file untouched when it cannot write.
    const brokenDir = await tempFolder('kettu-bot-storage-')
    const brokenStateFile = path.join(brokenDir, 'state', 'bots-requests-unreadable.json')
    mkdirSync(path.dirname(requestsFile(brokenDir)), { recursive: true })
    writeFileSync(requestsFile(brokenDir), text)
    writeFileSync(brokenStateFile, 'broken')
    const unblockBroken = blockFileWrites(brokenStateFile)
    const brokenState = openStorage(brokenDir)
    await brokenState.loadRequests()
    expect(brokenState.workUnread).toBe(true)
    expect(readFileSync(requestsFile(brokenDir), 'utf8')).toBe(text)
    unblockBroken()
  })

  it('requests ledger: is not written over while it cannot be kept', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    mkdirSync(path.dirname(requestsFile(dir)), { recursive: true })
    writeFileSync(requestsFile(dir), '{ not json')
    const copySpy = vi
      .spyOn(
        UnreadableEntries.prototype as unknown as { copyOf(target: string): Promise<string> },
        'copyOf',
      )
      .mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
    const store = openStorage(dir)
    expect(await store.loadRequests()).toEqual([])
    expect(store.workUnread).toBe(true)
    expect(readFileSync(requestsFile(dir), 'utf8')).toBe('{ not json')
    await store.saveRequests([])
    expect(readFileSync(requestsFile(dir), 'utf8')).toBe('{ not json')
    copySpy.mockRestore()

    const again = openStorage(dir)
    expect(await again.loadRequests()).toEqual([])
    expect(copiesOf(dir, requestsFile(dir))).toEqual(['{ not json'])
  })

  it('hand-offs ledger: is not written over until it is written down what did not read', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const text = JSON.stringify({ version: 1, handoffs: [handoff(1), { id: 'broken' }] })
    writeHandoffs(dir, text)
    const stateFile = path.join(dir, 'state', 'bots-handoffs-unreadable.json')
    const unblock = blockFileWrites(stateFile)
    const store = openStorage(dir)
    const { handoffs } = await store.loadHandoffLedger()
    expect(handoffs.map((h) => h.id)).toEqual(['handoff-1'])
    expect(store.workUnread).toBe(true)
    expect(store.handoffsUnread).toBe(true)
    expect(readFileSync(handoffsFile(dir), 'utf8')).toBe(text)
    await store.saveHandoffs(handoffs)
    expect(readFileSync(handoffsFile(dir), 'utf8')).toBe(text)

    // Corrupt unreadable state file itself leaves bots-handoffs.json untouched when it cannot write.
    writeFileSync(stateFile, 'broken')
    const brokenState = openStorage(dir)
    await brokenState.loadHandoffLedger()
    expect(brokenState.workUnread).toBe(true)
    expect(brokenState.handoffsUnread).toBe(true)
    expect(readFileSync(handoffsFile(dir), 'utf8')).toBe(text)

    unblock()
    rmSync(stateFile, { force: true })
    const recovered = openStorage(dir)
    await recovered.loadHandoffLedger()
    expect(readFileSync(handoffsFile(dir), 'utf8')).not.toContain('broken')
    expect(copiesOf(dir, handoffsFile(dir))).toContain(text)
  })

  it('hand-offs ledger: is not written over while it cannot be kept', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    writeHandoffs(dir, '{ not json')
    const copySpy = vi
      .spyOn(
        UnreadableEntries.prototype as unknown as { copyOf(target: string): Promise<string> },
        'copyOf',
      )
      .mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
    const store = openStorage(dir)
    expect(await store.loadHandoffs()).toEqual([])
    expect(store.workUnread).toBe(true)
    expect(store.handoffsUnread).toBe(true)
    expect(readFileSync(handoffsFile(dir), 'utf8')).toBe('{ not json')
    await store.saveHandoffs([])
    expect(readFileSync(handoffsFile(dir), 'utf8')).toBe('{ not json')
    copySpy.mockRestore()

    const again = openStorage(dir)
    expect(await again.loadHandoffs()).toEqual([])
    expect(copiesOf(dir, handoffsFile(dir))).toEqual(['{ not json'])
  })

  it('marks workUnread and mayHold when bots.db is damaged, and clears once the copy is removed', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const dbFile = path.join(dir, 'state', BOT_RECORDS_FILE)
    mkdirSync(path.dirname(dbFile), { recursive: true })
    writeFileSync(dbFile, 'not a sqlite database'.repeat(20))

    const store = openStorage(dir)
    expect(await store.loadRequests()).toEqual([])
    const dbCopies = readdirSync(path.dirname(dbFile)).filter((name) =>
      name.startsWith(`${BOT_RECORDS_FILE}.corrupt-`),
    )
    expect(dbCopies).toHaveLength(1)
    expect(store.workUnread).toBe(true)
    expect(store.requests.readWhole).toBe(false)
    expect(store.requests.mayHold('any-request-id')).toBe(true)
    expect(store.unreadable[0].notices()).toMatchObject([{ kind: 'botRecords', entries: null }])
    await store.close()

    // Deleting the corrupt copy lifts the hold on the next start.
    for (const name of dbCopies) rmSync(path.join(path.dirname(dbFile), name))
    const after = openStorage(dir)
    expect(await after.loadRequests()).toEqual([])
    expect(after.workUnread).toBe(false)
    expect(after.requests.readWhole).toBe(true)
    expect(after.requests.mayHold('any-request-id')).toBe(false)
  })

  it('notes a bots.db that corrupts while running without waiting for restart', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const stateDir = path.join(dir, 'state')
    const real = localBotRecords(dir, () => {})
    let corruptNext = false
    const store = openStorage(dir, {
      async call(name, params) {
        if (corruptNext) {
          corruptNext = false
          writeFileSync(path.join(stateDir, `${BOT_RECORDS_FILE}.corrupt-live`), 'broken')
          throw new BotRecordsError('damaged', 'corrupt')
        }
        return real.call(name, params)
      },
      close: () => real.close!(),
    })
    await store.loadRequests()
    expect(store.workUnread).toBe(false)
    expect(store.requests.mayHold('any-request-id')).toBe(false)

    corruptNext = true
    expect(await store.saveRequests([request(1)])).toBe(false)
    expect(store.workUnread).toBe(true)
    expect(store.requests.readWhole).toBe(false)
    expect(store.requests.mayHold('any-request-id')).toBe(true)
    expect(store.unreadable[0].notices()).toMatchObject([{ kind: 'botRecords', entries: null }])
  })

  it('tracks an unreadable request row inside a valid bots.db while keeping other rows readable', async () => {
    const dir = await tempFolder('kettu-bot-storage-')
    const init = openStorage(dir)
    await init.saveRequests([request(1)])
    await init.close()

    const dbFile = path.join(dir, 'state', BOT_RECORDS_FILE)
    const db = new DatabaseSync(dbFile)
    try {
      db.prepare(
        `INSERT INTO requests
          (id, bot_id, host_id, session_id, task_id, open, archived, created_at, updated_at,
            parent_id, source_session, thread_id, outside, json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'req-bad-json',
        BOT,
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

    const store = openStorage(dir)
    const loaded = await store.loadRequests()
    expect(loaded.map((r) => r.id)).toEqual(['req-1'])
    expect(store.workUnread).toBe(true)
    expect(store.requests.readWhole).toBe(false)
    expect(store.requests.mayHold('req-bad-json')).toBe(true)
    expect(store.requests.mayHold('req-unrelated')).toBe(false)
    expect(store.unreadable[0].any).toBe(true)
    await store.close()

    // Non-JSON text row matches any id as unreadable.
    const db2 = new DatabaseSync(dbFile)
    try {
      db2.prepare(`UPDATE requests SET json = '{truncated' WHERE id = 'req-bad-json'`).run()
    } finally {
      db2.close()
    }
    const store2 = openStorage(dir)
    expect((await store2.loadRequests()).map((r) => r.id)).toEqual(['req-1'])
    expect(store2.workUnread).toBe(true)
    expect(store2.requests.mayHold('any-id')).toBe(true)
    await store2.close()

    // Removing the bad row restores healthy state on next start.
    const db3 = new DatabaseSync(dbFile)
    try {
      db3.prepare(`DELETE FROM requests WHERE id = 'req-bad-json'`).run()
    } finally {
      db3.close()
    }
    const clean = openStorage(dir)
    expect((await clean.loadRequests()).map((r) => r.id)).toEqual(['req-1'])
    expect(clean.workUnread).toBe(false)
    expect(clean.requests.mayHold('req-bad-json')).toBe(false)
  })
})

describe('BotStorage.saveAvatar MIME sniffing', () => {
  const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
  const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const WEBP_BYTES = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ])

  it('stores bytes under their sniffed image extension when declared MIME mismatches', async () => {
    const dir = await tempFolder('kettu-bot-avatar-sniff-')
    const store = openStorage(dir)

    // Safari fallback: PNG bytes declared as image/webp must be stored as .png.
    const pngFile = await store.saveAvatar(BOT, 'image/webp', PNG_BYTES.toString('base64'))
    expect(pngFile).toMatch(/^avatar\.[0-9a-f]{12}\.png$/)
    expect(await store.readAvatarDataUrl(BOT, pngFile)).toBe(
      `data:image/png;base64,${PNG_BYTES.toString('base64')}`,
    )

    // JPEG bytes declared as image/webp must be stored as .jpg.
    const jpegFile = await store.saveAvatar(BOT, 'image/webp', JPEG_BYTES.toString('base64'))
    expect(jpegFile).toMatch(/^avatar\.[0-9a-f]{12}\.jpg$/)
    expect(await store.readAvatarDataUrl(BOT, jpegFile)).toBe(
      `data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}`,
    )

    // Matching WebP bytes stay .webp.
    const webpFile = await store.saveAvatar(BOT, 'image/webp', WEBP_BYTES.toString('base64'))
    expect(webpFile).toMatch(/^avatar\.[0-9a-f]{12}\.webp$/)
    expect(await store.readAvatarDataUrl(BOT, webpFile)).toBe(
      `data:image/webp;base64,${WEBP_BYTES.toString('base64')}`,
    )
  })

  it('rejects bytes whose header is not an allowed avatar image format', async () => {
    const dir = await tempFolder('kettu-bot-avatar-reject-')
    const store = openStorage(dir)
    const badPayloads = [
      Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8'),
      Buffer.from('plain text payload', 'utf8'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0b]),
      Buffer.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]),
    ]

    for (const payload of badPayloads) {
      await expect(store.saveAvatar(BOT, 'image/png', payload.toString('base64'))).rejects.toThrow(
        /Unsupported avatar image format/,
      )
    }
  })

  it('leaves previously stored legacy misnamed files untouched on disk', async () => {
    const dir = await tempFolder('kettu-bot-avatar-legacy-')
    const store = openStorage(dir)
    const botDir = store.botDir(BOT)
    mkdirSync(botDir, { recursive: true })
    const legacyFile = 'avatar.deadbeef1234.webp'
    writeFileSync(path.join(botDir, legacyFile), PNG_BYTES)

    // Reading an older file keeps working without mutating it on disk.
    expect(await store.readAvatarDataUrl(BOT, legacyFile)).toBe(
      `data:image/webp;base64,${PNG_BYTES.toString('base64')}`,
    )
    expect(readFileSync(path.join(botDir, legacyFile))).toEqual(PNG_BYTES)
  })
})
