// What a device hears of its host's sessions and Bots while they work, over its encrypted channel:
// no state twice, one that only says how far the work is a few seconds late at most, everything
// else at once, and a list it can always bring up to date from the last revision it was told.

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  HostEvent,
  HostMethod,
  HostParams,
  SessionListDelta,
  SessionSummary,
} from '@shared/agent-host'
import type { BotView } from '@shared/bots'
import type { PortChannel } from '@shared/port-channel'
import { setCompression } from '@shared/remote/channel'
import { noblePrimitives } from '@shared/remote/noble-primitives'
import { generateKeyPair } from '@shared/remote/noise'
import { setPrimitives, webCryptoPrimitives } from '@shared/remote/primitives'
import { PROTOCOL_VERSION } from '@shared/remote/protocol'
import { ActivityLog } from './activity'
import { DeviceStore } from './devices'
import { nodeCompression } from './node-channel'
import { PairingCodes } from './pairing'
import { RemoteServer } from './server'
import { StatePacer } from './state-pacer'
import { connectDevice } from './testing/device'
import { memoryPorts, memoryTransports } from './testing/memory'

/** The latest a device may hear of a change that waits. */
const LATEST_MS = 3_000
/** Long enough for a message to cross, and far shorter than anything waits. */
const AT_ONCE_MS = 20

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const session = (id: string, changes: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    title: 'Fix the login',
    status: 'running',
    attention: 'none',
    permissionCount: 0,
    phase: 'thinking',
    updatedAt: 1,
    ...changes,
  }) as SessionSummary

const bot = (changes: Partial<BotView> = {}): BotView =>
  ({
    id: 'bot-1',
    name: 'Coordinator',
    status: 'running',
    unread: false,
    activeCount: 3,
    needsYouCount: 0,
    lastActivityAt: 1,
    ...changes,
  }) as BotView

const summary = (rev: number, id: string, changes?: Partial<SessionSummary>): HostEvent => ({
  type: 'session.summary',
  summary: session(id, changes),
  rev,
})
const changed = (changes?: Partial<BotView>): HostEvent => ({
  type: 'bot.changed',
  bot: bot(changes),
})

/** Has the clock go on until `promise` settles. */
async function settled<T>(promise: Promise<T>): Promise<T> {
  let done = false
  const note = (): void => void (done = true)
  promise.then(note, note)
  while (!done) await vi.advanceTimersByTimeAsync(1)
  return promise
}

/** A phone on a host whose agent host the test plays, with the clock going by the test. */
async function connect() {
  setPrimitives(noblePrimitives)
  const compression = setCompression(nodeCompression)
  cleanups.push(() => {
    setPrimitives(webCryptoPrimitives)
    setCompression(compression)
  })
  vi.useFakeTimers()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-states-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const log = (): void => {}
  const devices = await DeviceStore.load(dir, log)
  const hostKey = await generateKeyPair()
  const key = await generateKeyPair()
  await devices.add({
    publicKey: Buffer.from(key.publicKey).toString('base64'),
    name: 'Phone',
    kind: 'ios',
    platform: 'ios',
    model: 'iPhone 17 Pro',
  })
  let agent!: PortChannel
  /** The id of a request for the session list, which the test answers. */
  let listing: number | null = null
  const server = new RemoteServer({
    staticKey: hostKey,
    host: { name: 'Studio', platform: process.platform, version: '1.0.0-test' },
    devices,
    activity: await ActivityLog.load(dir, log),
    pairing: new PairingCodes({ hostKey: hostKey.publicKey, addresses: () => [], send: () => {} }),
    uploads: path.join(dir, 'uploads'),
    openAgentPort: async () => {
      const [ours, theirs] = memoryPorts()
      agent = theirs
      theirs.onMessage((message) => {
        const { id, method } = message as { id: number; method: string }
        if (method === 'sessions.list') listing = id
        else theirs.send({ type: 'response', id, result: null })
      })
      return ours
    },
    changed: () => {},
    log,
  })
  cleanups.push(() => server.stop('stopping'))
  const [ours, theirs] = memoryTransports()
  server.accept(ours, 'direct')
  const phone = await settled(
    connectDevice({
      transport: theirs,
      hostKey: hostKey.publicKey,
      key,
      acks: true,
      hello: { protocol: { min: 1, max: PROTOCOL_VERSION } },
    }),
  )
  await settled(phone.first)

  return {
    /** Has the agent host say these, one after the other, and the clock go on for `ms`. */
    say: async (events: HostEvent[], ms = AT_ONCE_MS) => {
      for (const event of events) agent.send({ type: 'event', event })
      await vi.advanceTimersByTimeAsync(ms)
    },
    ask: <M extends HostMethod>(method: M, params: HostParams<M>) =>
      settled(phone.port.request(method, params)),
    /** Has the phone ask for the session list, which the agent host answers once `answer` runs. */
    askList: async () => {
      const list = phone.port.request('sessions.list', { since: 1 })
      await vi.advanceTimersByTimeAsync(AT_ONCE_MS)
      return (revision: number) => {
        const result = { revision, full: false, changed: [], removed: [] }
        agent.send({ type: 'response', id: listing, result })
        return settled(list)
      }
    },
    send: async (message: unknown) => {
      void phone.send(message)
      await vi.advanceTimersByTimeAsync(AT_ONCE_MS)
    },
    pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    heard: () => phone.port.events,
  }
}

describe('the states of sessions and Bots a device hears', () => {
  it('sends a Bot again only once something about it changed', async () => {
    const t = await connect()
    for (let i = 0; i < 5; i++) await t.say([changed()], 1_000)
    expect(t.heard()).toEqual([changed()])

    // The answer may have told the phone otherwise since, so the next one goes whatever it says.
    await t.ask('bots.get', { botId: 'bot-1' })
    await t.say([changed()])
    expect(t.heard()).toEqual([changed(), changed()])
  })

  it('sends a few of a hundred changes in a row, the last of them as it is', async () => {
    const t = await connect()
    for (let i = 1; i <= 100; i++) {
      const phase = i % 2 ? 'thinking' : 'execute'
      await t.say([summary(i, 's-1', { phase, updatedAt: i }), changed({ lastActivityAt: i })], 50)
    }
    await t.pass(LATEST_MS)

    const summaries = t.heard().filter((event) => event.type === 'session.summary')
    const bots = t.heard().filter((event) => event.type === 'bot.changed')
    expect(summaries.at(-1)).toEqual(summary(100, 's-1', { phase: 'execute', updatedAt: 100 }))
    expect(bots.at(-1)).toEqual(changed({ lastActivityAt: 100 }))
    // Over five seconds of changes.
    expect(summaries.length).toBeLessThanOrEqual(4)
    expect(bots.length).toBeLessThanOrEqual(4)
  })

  it.each<[string, Partial<SessionSummary>]>([
    ['an approval', { status: 'awaiting_permission', attention: 'permission', permissionCount: 1 }],
    ['a question', { phase: 'question', permissionCount: 1 }],
    ['an error', { status: 'failed', attention: 'error', error: 'The agent exited' }],
    ['the end of its turn', { status: 'ready', attention: 'unread', phase: null }],
    ['the end of all but its background work', { phase: 'waiting_background' }],
  ])('sends %s of a session at once, without what waited', async (_, changes) => {
    const t = await connect()
    await t.say([summary(1, 's-1')])
    await t.say([summary(2, 's-1', { phase: 'execute' })], 1_000)
    await t.say([summary(3, 's-1', changes)])
    expect(t.heard()).toEqual([summary(1, 's-1'), summary(3, 's-1', changes)])
    await t.pass(LATEST_MS)
    expect(t.heard()).toHaveLength(2)
  })

  it.each<[string, Partial<BotView>]>([
    ['needs the user', { status: 'needs_you', needsYouCount: 1 }],
    ['is done', { status: 'idle', unread: true, activeCount: 0 }],
  ])('sends that a Bot %s at once, without what waited', async (_, changes) => {
    const t = await connect()
    await t.say([changed()])
    await t.say([changed({ activeCount: 4, lastActivityAt: 2 })], 1_000)
    await t.say([changed(changes)])
    expect(t.heard()).toEqual([changed(), changed(changes)])
    await t.pass(LATEST_MS)
    expect(t.heard()).toHaveLength(2)
  })

  it('sends everything of what the phone has open at once, and what waited once it opens', async () => {
    const t = await connect()
    await t.say([summary(1, 'open'), summary(2, 'chat'), changed(), summary(3, 'other')])
    await t.say([summary(4, 'open', { updatedAt: 4 }), changed({ lastActivityAt: 4 })])
    expect(t.heard()).toHaveLength(4)
    await t.ask('sessions.show', { sessionIds: ['open'] })
    await t.ask('bots.show', { botId: 'bot-1', chatSessionId: 'chat' })
    expect(t.heard().slice(4)).toEqual([
      summary(4, 'open', { updatedAt: 4 }),
      changed({ lastActivityAt: 4 }),
    ])

    await t.say([summary(5, 'other', { updatedAt: 5 })])
    for (let i = 6; i < 14; i += 2) {
      const before = t.heard().length
      await t.say([
        summary(i, 'open', { updatedAt: i }),
        summary(i + 1, 'chat', { updatedAt: i }),
        changed({ lastActivityAt: i }),
      ])
      // The revision of `other`, which waits, is 5.
      expect(t.heard().slice(before)).toEqual([
        summary(4, 'open', { updatedAt: i }),
        summary(4, 'chat', { updatedAt: i }),
        changed({ lastActivityAt: i }),
      ])
    }

    // In the background it has nothing open, until it comes back.
    await t.pass(LATEST_MS)
    await t.send({ type: 'pace', ms: 1_000 })
    const away = t.heard().length
    await t.say([summary(14, 'open', { updatedAt: 14 })])
    expect(t.heard()).toHaveLength(away)
    await t.send({ type: 'pace', ms: 0 })
    expect(t.heard().slice(away)).toEqual([summary(14, 'open', { updatedAt: 14 })])
  })

  it('tells the phone its list is complete only up to a state that waits', async () => {
    const t = await connect()
    await t.say([summary(1, 'a'), summary(2, 'b'), summary(3, 'c')])
    const known = t.heard().length
    const approval = { status: 'awaiting_permission', permissionCount: 1 } as const
    await t.say([
      summary(4, 'a', { phase: 'execute' }),
      summary(5, 'c', { phase: 'execute' }),
      summary(6, 'b', approval),
      { type: 'session.removed', sessionId: 'c', rev: 7 },
    ])
    // Asked for what came since 3, the host still tells of the change of `a`.
    expect(t.heard().slice(known)).toEqual([
      summary(3, 'b', approval),
      { type: 'session.removed', sessionId: 'c', rev: 3 },
    ])
    await t.pass(LATEST_MS)
    expect(t.heard().slice(known + 2)).toEqual([summary(4, 'a', { phase: 'execute' })])
  })

  // The phone leaves out what came meanwhile and is no later than the list, by its `rev`.
  it('sends what waits first around a list the phone asks for', async () => {
    const t = await connect()
    await t.say([summary(1, 'a'), summary(2, 'b')])
    await t.say([summary(3, 'a', { updatedAt: 3 })])
    const answer = await t.askList()
    await t.say([summary(4, 'b', { title: 'Asked' }), summary(5, 'a', { updatedAt: 5 })])
    const waited = [summary(3, 'a', { updatedAt: 3 }), summary(4, 'b', { title: 'Asked' })]
    expect(t.heard().slice(2)).toEqual(waited)

    await answer(5)
    await t.say([summary(6, 'a', { updatedAt: 6 }), summary(7, 'b', { title: 'Answered' })])
    expect(t.heard().slice(4)).toEqual([
      summary(5, 'a', { updatedAt: 5 }),
      summary(6, 'a', { updatedAt: 6 }),
      summary(7, 'b', { title: 'Answered' }),
    ])
  })
})

describe('the session list of a device', () => {
  // The phones' apps keep it so: each event counts at once, its `rev` as how far the list is
  // complete, and once a list they asked for is here, the events since that are later than it
  // count again.
  it('can be brought up to date from its last revision at any time', () => {
    vi.useFakeTimers()
    let seed = 1253
    const random = (below: number): number => {
      seed = (seed * 48_271) % 2_147_483_647
      return seed % below
    }

    let revision = 0
    const host = new Map<string, { rev: number; summary: SessionSummary | null }>()
    const phone = new Map<string, SessionSummary>()
    let complete = 0
    let asked = 0
    let since: HostEvent[] | null = null
    let request: 'asked' | 'received' | SessionListDelta | null = null
    let answer: SessionListDelta | null = null

    const count = (event: HostEvent): void => {
      if (event.type === 'session.summary') phone.set(event.summary.id, event.summary)
      else if (event.type === 'session.removed') phone.delete(event.sessionId)
      else return
      complete = Math.max(complete, event.rev!)
    }
    const pacer = new StatePacer({
      send: (message) => {
        const { event } = message as { event: HostEvent }
        since?.push(event)
        count(event)
      },
      open: (_, id) => id === 's-0',
      listing: () => request !== null && request !== 'asked',
    })

    const change = (): void => {
      const id = `s-${random(5)}`
      const was = host.get(id)?.summary
      const rev = ++revision
      if (was && random(12) === 0) {
        host.set(id, { rev, summary: null })
        return pacer.take({ event: { type: 'session.removed', sessionId: id, rev } })
      }
      const summary = session(id, {
        ...was,
        updatedAt: rev,
        ...(random(5) === 0 ? { permissionCount: random(3) } : {}),
      })
      host.set(id, { rev, summary })
      pacer.take({ event: { type: 'session.summary', summary, rev } })
    }
    const list = (): void => {
      if (request === null && answer === null) {
        since = []
        asked = complete
        request = 'asked'
      } else if (request === 'asked') request = 'received'
      else if (request === 'received') {
        const later = [...host].filter(([, { rev }]) => rev > asked)
        request = {
          revision,
          full: false,
          changed: later.flatMap(([, { summary }]) => summary ?? []),
          removed: later.flatMap(([id, { summary }]) => (summary ? [] : id)),
        }
      } else if (request !== null) {
        pacer.answering('sessions.list', request)
        answer = request
        request = null
      } else if (answer !== null) {
        for (const summary of answer.changed) phone.set(summary.id, summary)
        for (const id of answer.removed) phone.delete(id)
        complete = Math.max(complete, answer.revision)
        for (const event of since!)
          if ((event as { rev: number }).rev > answer.revision) count(event)
        since = answer = null
      }
    }

    for (let step = 0; step < 20_000; step++) {
      const what = random(10)
      if (what < 6) change()
      else if (what < 8) list()
      else vi.advanceTimersByTime(random(900))
      if (since) continue
      for (const [id, { rev, summary }] of host) {
        if (rev <= complete) expect(phone.get(id) ?? null, `step ${step}`).toEqual(summary)
      }
    }
    while (since) list()
    vi.advanceTimersByTime(LATEST_MS)
    expect(phone).toEqual(
      new Map([...host].flatMap(([id, { summary }]) => (summary ? [[id, summary]] : []))),
    )
  })
})
