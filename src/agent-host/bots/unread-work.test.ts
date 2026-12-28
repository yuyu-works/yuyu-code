// Work, hand-offs and work in line whose session, request, hand-off or Bot has a record that did
// not read. Nothing may be ended or started for that: it says so, keeps hold of what it points at,
// and goes on once the record reads again or its copy is gone. Every `start` is the host starting
// over the same files.

import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RECORD_DAMAGED, type AgentStatus } from '@shared/agent-host'
import type { Bot, BotRemoteAnswer, BotRequest, BotWorkSessionState } from '@shared/bots'
import { MEMORY_BODY_CHARS } from '@shared/memory'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { FromSession } from '@shared/thread'
import { DamagedRecords } from '../damaged-records'
import { HostError } from '../errors'
import { QuietBotManager } from '../testing/bot-manager'
import { tempFolder } from '../testing/temp'
import { fullAccessHolds } from '../turn-origin'
import type { BotSessionBridge } from './manager'
import { BotStorage, type BotHandoffRecord } from './storage'

vi.setConfig({ testTimeout: 30_000 })

const APP = '/Users/dev/app'
const SERVER = { targetHostId: 'server', targetHostName: 'Server', projectPath: '/srv/app' }
const PATIENT = { timeout: 10_000 } // a second, the default, is short on a busy runner
const DAMAGED = { reason: RECORD_DAMAGED }
const log = (): void => {}

const settings = {
  ...DEFAULT_SETTINGS,
  locale: 'en',
  bots: { maxConcurrent: 6, allowAgentHandoff: true },
} as unknown as HostSettings
const agent = {
  id: 'claude-code',
  name: 'Claude Code',
  state: 'ready',
  kettuServer: { runs: true, ready: true },
  capabilities: { mcp: true, mcpHttp: true, resumeSession: true },
} as unknown as AgentStatus

let dir: string
let clock: number
let bot: Bot
let manager: QuietBotManager
/** The sessions that are listed, on either computer. */
let listed: Map<string, BotWorkSessionState>
/** The sessions whose record did not read, and those that turn out so once a message is sent. */
let unread: Set<string>
let refused: Set<string>
/** What was done since the last start: the sessions asked for, written to and opened. */
let asked: string[]
let sent: string[]
let opened: string[]
let reports: FromSession[]

const state = (status: string, more: Partial<BotWorkSessionState> = {}): BotWorkSessionState => ({
  status,
  permissionCount: 0,
  error: null,
  lastTurnEndedAt: null,
  workPending: false,
  ...more,
})
const cutOff = (): BotWorkSessionState =>
  state('closed', { interrupted: { at: clock, reason: 'restart' } })

function open(title: string): string {
  const sessionId = `s-${title}-${clock++}`
  opened.push(title)
  listed.set(sessionId, state('running'))
  return sessionId
}

const sessions = {
  createMainSession: async () => ({ sessionId: 's-main' }),
  createWorkSession: async ({ title }) => ({ sessionId: open(title), branch: null }),
  sendMessage: async (sessionId) => {
    sent.push(sessionId)
    if (unread.has(sessionId) || refused.has(sessionId)) {
      throw new HostError('not_found', 'The record did not read.', DAMAGED)
    }
  },
  readLatestReply: async (sessionId) => `Done in ${sessionId}.`,
  archiveSession: async () => {},
  deleteSession: async () => {},
  isSessionRunning: (sessionId) => listed.get(sessionId)?.status === 'running',
  workState: (sessionId) => {
    asked.push(sessionId)
    return unread.has(sessionId) ? null : (listed.get(sessionId) ?? null)
  },
  mayBeDamaged: (sessionId) => unread.has(sessionId),
  // As the host answers for a session it does not list.
  deliverReport: async (sessionId, _text, from) => {
    if (from.handoff) reports.push(from)
    return listed.has(sessionId)
  },
  botRefOf: () => ({ botId: bot.id, role: 'work', requestId: 'r', homeHostId: null }),
} as Partial<BotSessionBridge> as BotSessionBridge

async function remote(call: { kind: string; sessionId?: string }): Promise<BotRemoteAnswer> {
  const sessionId = call.sessionId ?? ''
  if (call.kind === 'list_targets') {
    const projects = [{ path: SERVER.projectPath, name: 'app' }]
    const agents = [{ id: 'claude-code', name: 'Claude Code', ready: true, mcp: true }]
    const host = { hostId: 'server', name: 'Server', platform: 'linux', online: true, self: false }
    return { ok: true, data: [{ ...host, projects, agents, load: null }] }
  }
  if (call.kind === 'dispatch_session') {
    return { ok: true, data: { sessionId: open('there'), branch: null } }
  }
  if (call.kind === 'read_session_reply') return { ok: true, data: `Done in ${sessionId}.` }
  const isSent = call.kind === 'send_session'
  if (!isSent && call.kind !== 'session_state') return { ok: true, data: null }
  const calls = isSent ? sent : asked
  calls.push(sessionId)
  if (unread.has(sessionId) || (isSent && refused.has(sessionId))) {
    const message = 'The record of this session could not be read.'
    return { ok: false, code: 'not_found', message, data: DAMAGED }
  }
  const found = listed.get(sessionId)
  if (!found) return { ok: false, code: 'not_found', message: 'Session not found.' }
  return { ok: true, data: isSent ? null : found }
}

async function start(): Promise<void> {
  await manager?.dispose()
  asked = []
  sent = []
  opened = []
  const damaged = new DamagedRecords(dir, log)
  await damaged.load()
  manager = new QuietBotManager({
    userDataPath: dir,
    platform: 'darwin',
    hostName: () => 'Studio Mac',
    settings: () => settings,
    projects: () => [{ path: APP, name: 'app', missing: false, lastOpenedAt: 1 }],
    agents: () => [agent],
    sessions,
    remote,
    damaged,
    emit: () => {},
    log,
    now: () => clock,
    reportDebounceMs: 5,
  })
  await manager.load()
}

beforeEach(async () => {
  dir = await tempFolder('kettu-unread-work-')
  clock = 1_765_000_000_000
  reports = []
  listed = new Map()
  unread = new Set()
  refused = new Set()
  await start()
  bot = await manager.create({
    name: 'Ops',
    handle: 'ops',
    agentId: 'claude-code',
    grants: [
      { kind: 'project', hostId: null, path: APP, level: 'commands' },
      { kind: 'project', hostId: 'server', path: SERVER.projectPath, level: 'commands' },
    ],
  })
  await manager.dispose()
})

afterEach(() => manager.dispose())

const job = (id: string, more: Partial<BotRequest> = {}): BotRequest => ({
  id,
  botId: bot.id,
  title: id,
  prompt: id,
  source: { kind: 'main' },
  targetHostId: null,
  targetHostName: 'Studio Mac',
  targetPlatform: 'darwin',
  projectPath: APP,
  projectName: 'app',
  agentId: 'claude-code',
  model: null,
  scope: { level: 'commands', web: true },
  worktree: false,
  branch: null,
  sessionId: null,
  status: 'queued',
  summary: null,
  error: null,
  dedupKey: null,
  createdAt: clock,
  updatedAt: clock,
  startedAt: null,
  endedAt: null,
  archivedAt: null,
  ...more,
})

const handoff = (id: string, more: Partial<BotHandoffRecord> = {}): BotHandoffRecord => ({
  id,
  botId: bot.id,
  sourceSessionId: 's-caller',
  entryId: `entry-${id}`,
  prompt: id,
  phase: 'waiting_requests',
  requestIds: [],
  fromBotId: null,
  title: id,
  chain: [bot.id],
  origin: 'owner',
  createdAt: clock,
  updatedAt: clock,
  ...more,
})

/** Leaves the ledgers for the next start, the records named in `damaged` as unreadable entries. */
async function leave(
  requests: BotRequest[],
  damaged: string[] = [],
  handoffs: BotHandoffRecord[] = [],
  withoutId = false,
): Promise<void> {
  const broken = new Set(damaged)
  const storage = new BotStorage(dir, log)
  try {
    await storage.saveRequests(requests.filter((request) => !broken.has(request.id)))
    await storage.saveHandoffs(handoffs.filter((item) => !broken.has(item.id)))
  } finally {
    await storage.close()
  }
  const stateDir = path.join(dir, 'state')
  const writeUnreadable = async (
    name: 'requests' | 'handoffs',
    kind: 'botRequests' | 'botHandoffs',
    entries: unknown[],
  ): Promise<void> => {
    if (entries.length === 0) return
    const copyName = `bots-${name}.json.corrupt-1`
    await writeFile(path.join(stateDir, copyName), JSON.stringify({ version: 1, [name]: entries }))
    await writeFile(
      path.join(stateDir, `bots-${name}-unreadable.json`),
      JSON.stringify({
        version: 1,
        copies: [{ name: copyName, kind, entries: entries.length }],
        entries: entries.map((value) => ({ list: name, value })),
      }),
    )
  }
  await writeUnreadable(
    'requests',
    'botRequests',
    requests
      .filter((request) => broken.has(request.id))
      .map((request) => ({ ...request, botId: null, ...(withoutId ? { id: undefined } : {}) })),
  )
  await writeUnreadable(
    'handoffs',
    'botHandoffs',
    handoffs.filter((item) => broken.has(item.id)).map((item) => ({ ...item, botId: null })),
  )
}

/** Throws the copies away, as the user does who has no more use for them. */
async function removeCopies(): Promise<void> {
  const folder = path.join(dir, 'state')
  for (const name of await readdir(folder)) {
    if (name.includes('.corrupt-')) {
      await rm(path.join(folder, name))
    }
  }
}

async function work(id: string): Promise<BotRequest | undefined> {
  return (await manager.workOf(bot.id)).find((request) => request.id === id)
}

/** Waits until the work is as told, since a start goes through its work after it loaded. */
const becomes = (id: string, expected: object): Promise<void> =>
  vi.waitFor(async () => expect(await work(id)).toMatchObject(expected), PATIENT)

async function endTurn(id: string): Promise<void> {
  const { sessionId } = (await work(id))!
  listed.set(sessionId!, state('ready', { lastTurnEndedAt: (clock += 1000) }))
  await manager.onLocalSessionUpdate({ sessionId: sessionId!, ...listed.get(sessionId!)! })
}

const UNREAD_SESSION = { status: 'failed', errorCode: 'bot_session_damaged' }
const HELD = { status: 'waiting_user', errorCode: 'bot_dependency_unread' }

describe('a session that did not read', () => {
  it('keeps a visible failure when an explicitly removed session also looks unreadable', async () => {
    await leave([job('run')])
    await start()
    await becomes('run', { status: 'running' })
    const sessionId = (await work('run'))!.sessionId!
    listed.delete(sessionId)
    unread.add(sessionId)
    await manager.onLocalSessionRemoved(sessionId)
    const gone = {
      status: 'failed',
      errorCode: 'bot_session_gone',
      sessionId: null,
      failureSeen: false,
    }
    await becomes('run', gone)
    expect((await work('run'))!.cutAt).toBeUndefined()
    await start()
    expect(await work('run')).toMatchObject(gone)
  })

  it.each([
    ['here', {}],
    ['on its computer', SERVER],
  ])('keeps its work %s, and takes it back once it does', async (_, where) => {
    const running = { ...where, status: 'running', startedAt: clock } as const
    await leave([
      job('done', { ...running, sessionId: 's-done' }),
      job('cut', { ...running, sessionId: 's-cut' }),
      job('new', { ...running, sessionId: 's-new' }),
      job('gone', { ...running, sessionId: 's-gone' }),
    ])
    unread = new Set(['s-done', 's-cut', 's-new'])
    // It stays so over another start, which asks for the sessions again.
    for (let starts = 0; starts < 2; starts++) {
      await start()
      await vi.waitFor(() => expect(asked).toEqual(expect.arrayContaining([...unread])), PATIENT)
      await becomes('done', { ...UNREAD_SESSION, sessionId: 's-done' })
      await becomes('cut', { ...UNREAD_SESSION, sessionId: 's-cut', cutAt: clock })
      await becomes('new', { ...UNREAD_SESSION, sessionId: 's-new' })
      expect((await work('cut'))!.ignoredRemoteSessionIds).toBeUndefined()
      await becomes('gone', { status: 'failed', errorCode: 'bot_session_gone', sessionId: null })
    }

    clock += 1000
    listed.set('s-done', state('ready', { lastTurnEndedAt: clock }))
    listed.set('s-cut', cutOff())
    // Cut off before its first turn, of which nothing but the time of the cut tells.
    listed.set('s-new', state('closed'))
    unread.clear()
    if (where === SERVER) {
      await manager.onRemoteEvent({ kind: 'host_online', hostId: 'server', hostName: 'Server' })
    } else {
      await start()
    }
    await becomes('done', { status: 'delivered', summary: 'Done in s-done.', error: null })
    // It was told as failed, so what is left to do waits for the user, in the same session.
    await becomes('cut', { status: 'waiting_user', sessionId: 's-cut', error: null })
    await becomes('new', { status: 'waiting_user', sessionId: 's-new', error: null })
    expect(sent).toEqual([])
    await manager.retryPending('cut')
    expect(await work('cut')).toMatchObject({ status: 'running', sessionId: 's-cut' })
    expect(sent).toEqual(['s-cut'])
    expect(opened).toEqual([])
  })

  it.each([
    ['approval_timeout', 'asked for'],
    ['approval_timeout', 'written to'],
    ['waiting_user', 'asked for'],
    ['waiting_user', 'written to'],
  ] as const)('is not given up for %s work when it is %s', async (status, when) => {
    await leave([job('job', { ...SERVER, status, startedAt: clock, sessionId: 's-1' })])
    listed.set('s-1', state('ready', { lastTurnEndedAt: clock }))
    await start()
    const lost = when === 'asked for' ? unread : refused
    lost.add('s-1')
    await manager.retryPending('job')
    expect(await work('job')).toMatchObject({ ...UNREAD_SESSION, sessionId: 's-1' })
    expect(sent).toEqual(when === 'asked for' ? [] : ['s-1'])
    expect(opened).toEqual([])
    // Whoever reads that may still have it done over.
    await manager.retryPending('job')
    expect(await work('job')).toMatchObject({ status: 'running', error: null })
    expect(opened).toEqual(['there'])
  })

  // A start leaves it alone while that other work is open.
  it.each([
    ['once that is done', 'running'],
    ['once the user has it go on', 'waiting_user'],
  ] as const)('is not given up for work that other work reports to, %s', async (_, status) => {
    const running = { status: 'running', startedAt: clock } as const
    await leave([
      job('folder', { ...running, status, workspace: true, sessionId: 's-folder' }),
      job('child', { ...running, parentRequestId: 'folder', sessionId: 's-child' }),
    ])
    unread.add('s-folder')
    listed.set('s-child', state('running'))
    await start()
    await vi.waitFor(() => expect(asked).toContain('s-child'), PATIENT)
    if (status === 'running') {
      await endTurn('child')
      await becomes('child', { status: 'delivered' })
    } else {
      await manager.retryPending('folder')
    }
    await becomes('folder', { ...UNREAD_SESSION, sessionId: 's-folder' })
    expect(opened).toEqual([])
  })

  it('lists only complete memory bodies across restarts', async () => {
    await start()
    const draft = { title: 'Ports', description: 'Relay settings' }
    const body = '📝'.repeat(MEMORY_BODY_CHARS)
    manager.noteMemoryProposal('s', 'full', { ...draft, body })
    manager.noteMemoryProposal('s', 'missing', draft)
    manager.noteMemoryProposal('s', 'long', { ...draft, body: body + '!' })
    const check = async (): Promise<void> => {
      const proposals = await manager.listMemoryProposals(bot.id)
      expect(proposals).toHaveLength(3)
      for (const proposal of proposals.slice(1)) {
        expect(proposal.bodyIncomplete).toBe(true)
        expect(proposal.body).toBeUndefined()
      }
      expect(proposals[0].body).toBe(body)
      expect(proposals[0].bodyIncomplete).toBeFalsy()
    }
    await check()
    await start()
    await check()
  })

  it('keeps the memory it proposed', async () => {
    await start()
    const propose = { title: 'Ports', description: 'The relay listens on 8443' }
    for (const id of ['s-damaged', 's-gone']) manager.noteMemoryProposal(id, 'entry', propose)
    const answer = (sessionId: string, data?: object): Promise<void> =>
      manager.answerMemoryProposal(bot.id, sessionId, 'entry', async () => {
        throw new HostError('not_found', 'Session not found.', data)
      })
    await expect(answer('s-damaged', DAMAGED)).rejects.toThrow()
    await expect(answer('s-gone')).rejects.toThrow()
    const kept = await manager.listMemoryProposals(bot.id)
    expect(kept.map(({ sessionId }) => sessionId)).toEqual(['s-damaged'])
  })
})

it('leaves a hand-off open while its work, what it led to or its Bot did not read', async () => {
  const ended = { status: 'delivered', endedAt: clock, sessionId: 's-1' } as const
  const other = 'bot-unread'
  await leave(
    [job('unread'), job('ended', ended)],
    ['unread', 'child'],
    [
      handoff('for-unread', { requestIds: ['ended', 'unread'] }),
      handoff('as-unread', { requestId: 'unread' }),
      handoff('parent'),
      handoff('child', { parentHandoffId: 'parent' }),
      handoff('to-unread', { botId: other, chain: [other], phase: 'awaiting_main' }),
      handoff('for-gone', { requestIds: ['gone'] }),
    ],
  )
  await mkdir(path.join(dir, 'bots', other))
  await writeFile(path.join(dir, 'bots', other, 'bot.json'), '{')
  const left = async (): Promise<string[]> => {
    const { handoffs } = await new BotStorage(dir, log).loadHandoffLedger()
    return handoffs.map(({ id }) => id).sort()
  }
  for (let starts = 0; starts < 2; starts++) {
    await start()
    expect(await left()).toEqual(['as-unread', 'for-unread', 'parent', 'to-unread'])
  }
  await removeCopies()
  await rm(path.join(dir, 'bots', other), { recursive: true })
  await start()
  expect(await left()).toEqual([])
})

describe('work in line behind a request that did not read', () => {
  // All in one folder, where one writes at a time, and with room for one.
  const inPlace = { inPlace: true, repository: true } as const

  it('stops and says why, until the user decides or the copy is gone', async () => {
    const ended = { status: 'failed', startedAt: clock, endedAt: clock } as const
    await leave(
      [
        job('first', inPlace),
        job('redone', inPlace),
        job('failed', { ...inPlace, ...ended, supersededBy: 'redone' }),
        job('after', { ...inPlace, waitsFor: 'first' }),
        job('behind', { ...inPlace, waitsFor: 'first', waitsForWriter: true }),
        job('later', { ...inPlace, waitsFor: 'first' }),
        job('after-redone', { ...inPlace, waitsFor: 'failed' }),
        job('free', { ...inPlace, createdAt: clock + 1 }),
      ],
      ['first', 'redone'],
    )
    const storage = new BotStorage(dir, log)
    const [saved] = await storage.loadAllBots()
    await storage.saveBotConfig({ ...saved!.bot, limits: { ...bot.limits, maxConcurrent: 1 } })
    for (let starts = 0; starts < 2; starts++) {
      await start()
      await becomes('free', { status: 'running' })
      for (const id of ['after', 'behind', 'later', 'after-redone']) {
        expect(await work(id)).toMatchObject({
          ...HELD,
          error: expect.stringContaining('could not be read') as string,
        })
      }
    }

    expect(await manager.retryPending('after')).toMatchObject({ status: 'queued', error: null })
    await manager.cancelRequest('behind')
    expect(await work('behind')).toMatchObject({ status: 'cancelled' })
    // Asked for again it is no wiser.
    await manager.retryPending('behind')
    expect(await work('behind')).toMatchObject(HELD)
    await manager.cancelRequest('behind')
    await endTurn('free')
    await becomes('after', { status: 'running', error: null })
    expect(opened).toEqual(['after'])

    await removeCopies()
    await start()
    await becomes('after', { status: 'running' })
    expect(await work('later')).toMatchObject({ status: 'queued', error: null })
    await endTurn('after')
    await becomes('later', { status: 'running' })
    await endTurn('later')
    // The attempt that took over is gone for good, so what is left is the one that failed.
    await becomes('after-redone', { status: 'failed' })
    expect(opened).toEqual(['later'])
  })

  it('carries on in the session it has', async () => {
    const waits = { ...inPlace, startedAt: clock, cutAt: clock, waitsForWriter: true } as const
    await leave(
      [
        job('first', inPlace),
        job('let-go', { ...waits, waitsFor: 'first', sessionId: 's-let-go' }),
        job('went-on', { ...waits, waitsFor: 'first', sessionId: 's-went-on' }),
      ],
      ['first'],
    )
    listed.set('s-let-go', cutOff())
    listed.set('s-went-on', cutOff())
    await start()
    await becomes('let-go', HELD)
    await becomes('went-on', HELD)
    // The user wrote to its session rather than pressing the button.
    listed.set('s-went-on', state('running'))
    await manager.onLocalSessionUpdate({ sessionId: 's-went-on', ...state('running') })
    expect(await work('went-on')).toMatchObject({ status: 'running', error: null })
    await endTurn('went-on')
    await manager.retryPending('let-go')
    await becomes('let-go', { status: 'running', sessionId: 's-let-go', error: null })
    await vi.waitFor(() => expect(sent).toEqual(['s-let-go']), PATIENT)
    expect(opened).toEqual([])
  })

  it('takes no more behind it, and goes behind the attempt that takes over', async () => {
    const ended = { status: 'failed', startedAt: clock, endedAt: clock } as const
    await leave(
      [
        job('redone'),
        job('failed', { ...ended, supersededBy: 'redone' }),
        job('next', { waitsFor: 'failed' }),
      ],
      ['redone'],
    )
    await start()
    await becomes('next', HELD)
    const dispatch = {
      botId: bot.id,
      targetHostId: null,
      projectPath: APP,
      title: 'new',
      prompt: 'new',
    }
    await expect(manager.dispatch({ ...dispatch, after: 'failed' })).rejects.toThrow(
      'could not be read',
    )
    const { id } = await manager.dispatch({ ...dispatch, retryOf: 'failed' })
    expect(await work('next')).toMatchObject({ status: 'queued', waitsFor: id, error: null })
    await endTurn(id)
    await becomes('next', { status: 'running' })
  })
})

it('takes work whose parent did not read for what is still open and may come from outside', async () => {
  const ended = { status: 'delivered', startedAt: clock, endedAt: clock } as const
  const archived = { ...ended, archivedAt: clock }
  const folder = { ...ended, workspace: true, level: 'full' } as const
  await leave(
    [
      job('parent', { ...archived, sessionId: 's-parent' }),
      job('lost-child', { parentRequestId: 'parent' }),
      job('alone', { ...archived, sessionId: 's-alone' }),
      job('lost-parent'),
      job('child', { ...folder, parentRequestId: 'lost-parent', sessionId: 's-child' }),
      job('orphan', { ...folder, parentRequestId: 'gone', sessionId: 's-orphan' }),
    ],
    ['lost-child', 'lost-parent'],
  )
  for (const id of ['parent', 'alone', 'child', 'orphan']) {
    listed.set(`s-${id}`, state('ready', { lastTurnEndedAt: clock }))
  }
  await start()
  clock += 1000
  expect(manager.handoffTrailOf('s-child').origin).toBe('outside')
  expect(manager.handoffTrailOf('s-orphan').origin).toBe('owner')
  expect(manager.folderDispatchLevel('s-child')).toBe('commands')
  expect(manager.folderDispatchLevel('s-orphan')).toBe('full')
})

describe('deleted work of a hand-off', () => {
  const done = (id: string, more: Partial<BotRequest> = {}): BotRequest =>
    job(id, { status: 'delivered', sessionId: `s-${id}`, endedAt: clock, ...more })
  const running = (id: string): BotRequest => {
    const sessionId = `s-${id}`
    listed.set(sessionId, state('running'))
    return job(id, {
      sessionId,
      status: 'running',
      startedAt: clock,
      turnOrigin: 'owner',
      source: { kind: 'handoff', handoffId: 'h', sessionId: 's-caller' },
    })
  }
  const handoffsFile = () => path.join(dir, 'state', 'bots-handoffs.json')
  const ledger = () => new BotStorage(dir, log).loadHandoffLedger()
  const openHandoff = async (id = 'h') => (await ledger()).handoffs.find((h) => h.id === id)

  async function reassignToSelf(): Promise<BotRequest> {
    const next = await manager.reassign({
      handoffId: 'h',
      target: { kind: 'self', hostId: null, projectPath: APP },
    })
    return (await work(next.request!.id))!
  }

  async function pair(): Promise<void> {
    await leave(
      [done('a', { turnOrigin: 'owner', prompt: 'Deleted prompt' }), running('b'), job('broken')],
      ['broken'],
      [handoff('h', { requestIds: ['a', 'b'], fromBotId: bot.id })],
      true,
    )
    await start()
    expect(manager.unreadable[0].mayHold('any-missing-id')).toBe(true)
    await becomes('b', { status: 'running', turnOrigin: 'owner' })
  }

  it('keeps deleted work out of a fallback file left at database commit', async () => {
    await pair()
    const { storage } = manager as unknown as { storage: BotStorage }
    const snapshot = await tempFolder('kettu-handoff-restart-')
    const save = storage.records.saveRequests.bind(storage.records)
    const writes = vi.spyOn(storage.records, 'saveRequests').mockResolvedValueOnce(false)
    try {
      await manager.archiveRequests(['a'])
      const file = path.join(dir, 'state', 'bots-requests.json')
      expect(JSON.parse(await readFile(file, 'utf8')).requests).toContainEqual(
        expect.objectContaining({ id: 'a' }),
      )
      writes.mockImplementationOnce(async (...args) => {
        const saved = await save(...args)
        // Stop between committing the removal and dropping the fallback file.
        await cp(dir, snapshot, { recursive: true })
        return saved
      })
      expect((await manager.deleteRequests(['a'])).deletedRequestIds).toEqual(['a'])
    } finally {
      writes.mockRestore()
    }
    dir = snapshot
    await start()
    expect(await work('a')).toBeUndefined()
    expect(await openHandoff()).toMatchObject({ deletedRequestIds: ['a'] })
    await endTurn('b')
    await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
  })

  describe.each([false, true])('clock corrections (restart: %s)', (restart) => {
    it.each(['delete first', 'correct first'])(
      'never restores deleted work on a late correction (%s)',
      async (order) => {
        listed.set('s-a', state('ready', { lastTurnEndedAt: clock }))
        await pair()
        const { storage } = manager as unknown as { storage: BotStorage }
        const initial = clock
        if (order === 'delete first') listed.set('s-a', state('running'))
        clock -= 100
        const send = await manager.rearmForRework(null, 's-a')
        expect(send).not.toBeNull()
        const snapshot = restart ? await tempFolder('kettu-handoff-restart-') : null
        const commit = storage.records.saveRequests.bind(storage.records)
        const save = vi.spyOn(storage.records, 'saveRequests').mockResolvedValueOnce(false)
        try {
          if (order === 'correct first') {
            await send!.rollback()
          } else {
            // A real result lets the user delete the job before the failed send answers.
            await endTurn('a')
          }
          expect(await work('a')).toMatchObject({
            status: 'delivered',
            updatedAt: Math.max(initial, clock),
          })
          if (snapshot) {
            save.mockImplementationOnce(async (...args) => {
              const saved = await commit(...args)
              await cp(dir, snapshot, { recursive: true })
              return saved
            })
          }
          expect((await manager.deleteRequests(['a'])).deletedRequestIds).toEqual(['a'])
        } finally {
          save.mockRestore()
        }
        if (snapshot) {
          dir = snapshot
          await start()
        }
        if (order === 'delete first') await send!.rollback()
        expect(await manager.rearmForRework(null, 's-a')).toBeNull()
        expect(await work('a')).toBeUndefined()
        expect(await openHandoff()).toMatchObject({ deletedRequestIds: ['a'] })
        await endTurn('b')
        await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
        expect(reports[0]!.handoff).toMatchObject({ status: 'completed', result: 'Done in s-b.' })
      },
    )

    it.each(['delete first', 'correct first'])(
      'keeps a settled hand-off closed through an equal-time correction (%s)',
      async (order) => {
        await pair()
        if (order === 'delete first') await manager.deleteRequests(['a'])
        await endTurn('b')
        await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
        const { history } = await ledger()
        expect(history).toMatchObject([{ id: 'h', status: 'completed' }])
        const published = (clock += 100)
        const send = await manager.rearmForRework(null, 's-b')
        expect(send).not.toBeNull()
        const { storage } = manager as unknown as { storage: BotStorage }
        const save = vi.spyOn(storage.records, 'saveRequests').mockResolvedValueOnce(false)
        try {
          clock -= 200
          await send!.rollback()
        } finally {
          save.mockRestore()
        }
        if (restart) {
          // No session result is available to repair a failed rollback on startup.
          listed.set('s-b', state('ready'))
          await start()
        }
        if (order === 'correct first') await manager.deleteRequests(['a'])
        expect(await work('b')).toMatchObject({
          status: 'delivered',
          updatedAt: published,
          summary: 'Done in s-b.',
        })
        expect(await work('a')).toBeUndefined()
        expect(await ledger()).toMatchObject({ handoffs: [], history })
        expect(reports).toHaveLength(1)
      },
    )
  })

  describe.each(['direct', 'session'])('%s deletion', (via) => {
    const remove = async (): Promise<string[]> =>
      via === 'direct'
        ? (await manager.deleteRequests(['a'])).deletedRequestIds
        : manager.removeEndedRequestsForSession(null, 's-a')

    async function interruptDeletion(): Promise<void> {
      await pair()
      const { storage } = manager as unknown as { storage: BotStorage }
      const save = vi.spyOn(storage, 'saveHandoffs').mockRejectedValueOnce(new Error('Disk full'))
      try {
        await expect(remove()).rejects.toThrow('Disk full')
        expect(await storage.records.requests(['a'])).toHaveLength(0)
        // Restart from the files before shutdown can write anything else.
        const snapshot = await tempFolder('kettu-handoff-restart-')
        await cp(dir, snapshot, { recursive: true })
        dir = snapshot
        expect(await openHandoff()).not.toHaveProperty('deletedRequestIds')
      } finally {
        save.mockRestore()
      }
    }

    it('recovers a deletion after the first hand-off write fails', async () => {
      await interruptDeletion()
      await start()
      expect(manager.unreadable[0].mayHold('a')).toBe(true)
      expect(await work('a')).toBeUndefined()
      expect(await openHandoff()).toMatchObject({
        requestIds: ['a', 'b'],
        deletedRequestIds: ['a'],
      })
      const { storage } = manager as unknown as { storage: BotStorage }
      expect(await storage.records.pendingHandoffDeletions()).toEqual([])
      expect(reports).toEqual([])
      await endTurn('b')
      await becomes('b', { status: 'delivered' })
      await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
      expect(reports).toMatchObject([{ handoff: { status: 'completed', result: 'Done in s-b.' } }])
      expect(reports[0]!.turnOrigin).toBeUndefined()
      expect(reports[0]!.ceiling).toBeUndefined()
      await start()
      expect(await openHandoff()).toBeUndefined()
      expect((await reassignToSelf()).turnOrigin).toBeUndefined()
      expect(reports).toHaveLength(1)
    })

    it.each(['createdAt', 'entryId', 'request'])(
      'does not reuse a deletion after the same ids return with a new %s',
      async (changed) => {
        await interruptDeletion()
        if (changed === 'request') {
          const storage = new BotStorage(dir, log)
          try {
            // A new request of the same name was saved, then lost without a confirmed link.
            await storage.saveRequests([done('a', { createdAt: clock + 1 })])
            await storage.saveRequests([], ['a'])
          } finally {
            await storage.close()
          }
        } else {
          const replacement = (await openHandoff())!
          if (changed === 'createdAt') replacement.createdAt++
          else replacement.entryId = 'new-entry'
          await writeFile(handoffsFile(), JSON.stringify({ version: 1, handoffs: [replacement] }))
        }
        await start()
        await endTurn('b')
        await becomes('b', { status: 'delivered' })
        await start()
        expect(await openHandoff()).toMatchObject({ phase: 'waiting_requests' })
        expect(await openHandoff()).not.toHaveProperty('deletedRequestIds')
        expect(reports).toEqual([])
      },
    )

    it.each([false, true])(
      'settles once with the remaining result (restart: %s)',
      async (restart) => {
        await pair()
        expect(await remove()).toEqual(['a'])
        expect(await openHandoff()).toMatchObject({ requestIds: ['a', 'b'] })
        if (restart) await start()
        expect(manager.unreadable[0].mayHold('a')).toBe(true)
        expect(await openHandoff()).toBeDefined()
        expect(reports).toEqual([])
        await endTurn('b')
        await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
        await becomes('b', { status: 'delivered', summary: 'Done in s-b.' })
        expect(reports).toMatchObject([
          { handoff: { id: 'h', status: 'completed', result: 'Done in s-b.' } },
        ])
        expect(reports[0]!.turnOrigin).toBeUndefined()
        expect(reports[0]!.ceiling).toBeUndefined()
        expect(await openHandoff()).toBeUndefined()
        await start()
        expect((await ledger()).handoffs).toEqual([])
        expect((await ledger()).history).toMatchObject([{ id: 'h', status: 'completed' }])
        expect(reports).toHaveLength(1)
      },
    )

    it('keeps a gap when reassigning a settled hand-off after restart', async () => {
      await pair()
      expect(await remove()).toEqual(['a'])
      await endTurn('b')
      await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
      expect(reports[0]!.turnOrigin).toBeUndefined()
      const saved = await readFile(handoffsFile(), 'utf8')
      expect(saved).not.toContain('Deleted prompt')
      expect(saved).not.toContain('"a"')
      await start()
      expect(manager.unreadable[0].mayHold('a')).toBe(true)
      expect(await ledger()).toMatchObject({
        handoffs: [],
        history: [{ id: 'h', status: 'completed' }],
      })
      expect(await work('a')).toBeUndefined()
      expect(await work('b')).toMatchObject({ status: 'delivered', turnOrigin: 'owner' })
      const replacement = await reassignToSelf()
      expect(replacement.turnOrigin).toBeUndefined()
      expect(fullAccessHolds(replacement.turnOrigin)).toBe(false)
      expect(reports).toHaveLength(1)
    })

    it.each([
      { turnOrigin: 'unattended', expected: 'unattended' },
      { turnOrigin: 'owner', expected: undefined },
    ] as const)(
      'checks the original $turnOrigin source when the parent is deleted after settlement',
      async ({ turnOrigin, expected }) => {
        const child = { ...running('b'), parentRequestId: 'a' }
        const parent = done('a', {
          workspace: true,
          source: child.source,
          turnOrigin,
          prompt: 'Deleted prompt',
        })
        await leave(
          [parent, child],
          [],
          [handoff('h', { requestIds: ['a', 'b'], fromBotId: bot.id })],
        )
        await start()
        await endTurn('b')
        await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
        expect(reports[0]!.turnOrigin).toBe(turnOrigin)
        expect(await remove()).toEqual(['a'])
        await start()
        expect(await work('a')).toBeUndefined()
        expect(await work('b')).toMatchObject({ parentRequestId: 'a', turnOrigin: 'owner' })
        expect(await readFile(handoffsFile(), 'utf8')).not.toContain('Deleted prompt')
        const replacement = await reassignToSelf()
        expect(replacement.turnOrigin).toBe(expected)
        expect(fullAccessHolds(replacement.turnOrigin)).toBe(false)
        expect(reports).toHaveLength(1)
      },
    )

    it.each([false, true])(
      'confirms a deletion after a database miss (restart before next write: %s)',
      async (immediate) => {
        await pair()
        const { storage } = manager as unknown as { storage: BotStorage }
        const save = vi.spyOn(storage.records, 'saveRequests').mockResolvedValueOnce(false)
        try {
          expect(await remove()).toEqual(['a'])
          expect(save).toHaveBeenCalledWith(
            expect.anything(),
            ['a'],
            [expect.objectContaining({ id: 'h', requestId: 'a' })],
          )
          expect(await storage.records.requests(['a'])).toHaveLength(0)
        } finally {
          save.mockRestore()
        }
        if (immediate) await start()
        expect(await openHandoff()).toMatchObject({ deletedRequestIds: ['a'] })
        expect(reports).toEqual([])
        await endTurn('b')
        await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
        await start()
        expect(await work('a')).toBeUndefined()
        expect(await openHandoff()).toBeUndefined()
        expect(reports).toMatchObject([
          { handoff: { status: 'completed', result: 'Done in s-b.' } },
        ])
        expect((await reassignToSelf()).turnOrigin).toBeUndefined()
      },
    )

    it('does not report success while the database refuses the deletion', async () => {
      await pair()
      const { storage } = manager as unknown as { storage: BotStorage }
      const save = vi.spyOn(storage.records, 'saveRequests').mockResolvedValue(false)
      try {
        await expect(remove()).rejects.toMatchObject({ code: 'unavailable' })
        expect(await openHandoff()).not.toHaveProperty('deletedRequestIds')
        expect(await storage.records.requests(['a'])).toHaveLength(1)
        expect(reports).toEqual([])
      } finally {
        save.mockRestore()
      }
      await endTurn('b')
      await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
      await start()
      expect(await work('a')).toBeUndefined()
      expect(await openHandoff()).toBeUndefined()
      expect(reports).toMatchObject([{ handoff: { status: 'completed', result: 'Done in s-b.' } }])
      expect((await reassignToSelf()).turnOrigin).toBeUndefined()
    })

    it('includes earlier attempts without a session', async () => {
      await leave(
        [
          done('old', { sessionId: null, supersededBy: 'a' }),
          done('a', { taskId: 'old' }),
          running('b'),
          job('broken'),
        ],
        ['broken'],
        [handoff('h', { requestIds: ['old', 'a', 'b'] })],
        true,
      )
      await start()
      expect((await remove()).sort()).toEqual(['a', 'old'])
      expect(await openHandoff()).toMatchObject({ deletedRequestIds: ['old', 'a'] })
      await start()
      expect(await openHandoff()).toMatchObject({ deletedRequestIds: ['old', 'a'] })
      await endTurn('b')
      await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
      expect(reports).toMatchObject([{ handoff: { result: 'Done in s-b.' } }])
    })
  })

  it.each([false, true])(
    'keeps unread work after a deletion that found nothing (no id: %s)',
    async (withoutId) => {
      await leave(
        [job('a'), running('b')],
        ['a'],
        [handoff('h', { requestIds: ['a', 'b'] })],
        withoutId,
      )
      await start()
      expect(manager.unreadable[0].mayHold('a')).toBe(true)
      expect((await manager.deleteRequests(['a'])).deletedRequestIds).toEqual([])
      expect(await manager.removeEndedRequestsForSession(null, 's-a')).toEqual([])
      await endTurn('b')
      await becomes('b', { status: 'delivered' })
      for (let i = 0; i < 2; i++) {
        expect(await openHandoff()).toBeDefined()
        await start()
      }
      expect(await openHandoff()).toBeDefined()
      expect(reports).toEqual([])
    },
  )

  it.each([
    { broken: false, requestIds: ['a'] },
    { broken: true, requestIds: ['a'] },
    { broken: true, requestId: 'a', requestIds: [] },
    { broken: true, requestId: 'a', requestIds: ['a'] },
  ])(
    'reports the last deletion once while reading its reply (%j)',
    async ({ broken, ...links }) => {
      await leave(
        [running('a'), ...(broken ? [job('broken')] : [])],
        ['broken'],
        [handoff('h', links)],
        true,
      )
      await start()
      expect(await openHandoff()).toBeDefined()
      expect(reports).toEqual([])
      const reply = Promise.withResolvers<string>()
      const read = vi.spyOn(sessions, 'readLatestReply').mockReturnValueOnce(reply.promise)
      const end = endTurn('a')
      try {
        await becomes('a', { status: 'delivered' })
        expect(read).toHaveBeenCalledWith('s-a')
        expect(reports).toEqual([])
        expect((await manager.deleteRequests(['a'])).deletedRequestIds).toEqual(['a'])
      } finally {
        reply.resolve('Too late')
        await end
        read.mockRestore()
      }
      expect(reports).toMatchObject([
        {
          handoff: { status: 'failed', result: 'Dispatched work records are no longer available.' },
        },
      ])
      await start()
      expect(await openHandoff()).toBeUndefined()
      expect(reports).toHaveLength(1)
    },
  )

  it('leaves the links unchanged if any selected work is running', async () => {
    await pair()
    const before = await openHandoff()
    await expect(manager.deleteRequests(['a', 'b'])).rejects.toMatchObject({ code: 'restricted' })
    expect(await openHandoff()).toEqual(before)
    expect(await work('a')).toBeDefined()
    expect(reports).toEqual([])
  })

  it('marks only removed work of the same Bot and keeps waiting for a child', async () => {
    await start()
    const other = await manager.create({ name: 'Other', handle: 'other', agentId: 'claude-code' })
    await manager.dispose()
    await leave(
      [
        done('a'),
        done('failed', { status: 'failed', failureSeen: false, sessionId: 's-a' }),
        running('b'),
        job('broken'),
      ],
      ['broken'],
      [
        handoff('parent', { requestIds: ['a', 'failed'] }),
        handoff('h', { parentHandoffId: 'parent', requestIds: ['b'] }),
        handoff('another', { botId: other.id, requestIds: ['a', 'unread'] }),
      ],
      true,
    )
    await start()
    expect(await manager.removeEndedRequestsForSession(null, 's-a')).toEqual(['a'])
    expect(await work('failed')).toMatchObject({
      status: 'failed',
      failureSeen: false,
      sessionId: null,
    })
    expect(await openHandoff('parent')).toMatchObject({ deletedRequestIds: ['a'] })
    expect(await openHandoff('another')).not.toHaveProperty('deletedRequestIds')
    expect(await openHandoff()).not.toHaveProperty('deletedRequestIds')
    await start()
    expect(await openHandoff('parent')).toBeDefined()
    expect(reports).toEqual([])
    await endTurn('b')
    await vi.waitFor(async () => expect(await openHandoff('parent')).toBeUndefined(), PATIENT)
  })

  it('reads only distinct linked ids and waits for live work even when marked deleted', async () => {
    const record = handoff('h', { requestId: 'b', requestIds: ['a'] })
    await leave(
      [running('b'), job('broken')],
      ['broken'],
      [{ ...record, deletedRequestIds: ['a', null, 'b', 'a', '', 'other', 3] } as BotHandoffRecord],
      true,
    )
    expect(await openHandoff()).toMatchObject({ deletedRequestIds: ['a', 'b'] })
    await start()
    expect(await openHandoff()).toBeDefined()
    expect(reports).toEqual([])
    await endTurn('b')
    await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
    expect(reports).toMatchObject([{ handoff: { status: 'completed', result: 'Done in s-b.' } }])
    expect(reports[0]!.turnOrigin).toBeUndefined()
  })

  it.each(['rejected', 'unsaved'])(
    'does not certify a deletion when the write is %s',
    async (failure) => {
      await pair()
      const { storage } = manager as unknown as { storage: BotStorage }
      const save = vi.spyOn(storage, 'saveRequests')
      save.mockResolvedValue(false)
      try {
        if (failure === 'rejected') {
          save.mockRejectedValueOnce(new Error('Write failed'))
          await expect(manager.deleteRequests(['a'])).rejects.toThrow('Write failed')
        } else {
          await expect(manager.deleteRequests(['a'])).rejects.toMatchObject({ code: 'unavailable' })
        }
        await endTurn('b')
        await becomes('b', { status: 'delivered' })
        expect(await openHandoff()).not.toHaveProperty('deletedRequestIds')
        expect(await openHandoff()).toBeDefined()
        expect(reports).toEqual([])
      } finally {
        save.mockRestore()
      }
    },
  )

  async function settleCompleteHandoff(): Promise<void> {
    await leave(
      [running('b'), job('broken')],
      ['broken'],
      [handoff('h', { requestIds: ['b'], fromBotId: bot.id })],
      true,
    )
    await start()
    await endTurn('b')
    await vi.waitFor(() => expect(reports).toHaveLength(1), PATIENT)
  }

  it('keeps a complete origin when reassigning a settled hand-off after restart', async () => {
    await settleCompleteHandoff()
    await start()
    expect(manager.unreadable[0].mayHold('any-missing-id')).toBe(true)
    expect((await ledger()).history).toMatchObject([{ id: 'h', status: 'completed' }])
    const [view] = (await manager.get(bot.id)).handoffs!
    expect(view).not.toHaveProperty('allRequestsPresent')
    expect(view).not.toHaveProperty('workOrigin')
    expect(view).not.toHaveProperty('workCount')
    expect((await reassignToSelf()).turnOrigin).toBe('owner')
  })

  it.each([undefined, 'true'])(
    'requires explicit evidence of complete work in history (stored: %s)',
    async (allRequestsPresent) => {
      await settleCompleteHandoff()
      await manager.dispose()
      const saved = await ledger()
      const history = [{ ...saved.history[0], allRequestsPresent }]
      await writeFile(handoffsFile(), JSON.stringify({ version: 1, ...saved, history }))
      await start()
      expect((await reassignToSelf()).turnOrigin).toBeUndefined()
    },
  )

  it.each([false, true])(
    'keeps reassignment origin conservative after restarting (deleted: %s)',
    async (deleted) => {
      await pair()
      if (deleted) await manager.deleteRequests(['a'])
      await start()
      expect((await reassignToSelf()).turnOrigin).toBe(deleted ? undefined : 'owner')
    },
  )
})
