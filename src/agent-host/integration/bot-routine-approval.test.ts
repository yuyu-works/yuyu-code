// A routine bound to a Bot runs out of sight, so what its run may not do on its own is asked in
// the Bot's chat, where the user's answer lets the run go on.
import { cp, readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ALREADY_ANSWERED, type HostEvent } from '@shared/agent-host'
import type { BotRequest } from '@shared/bots'
import { routineApprovalContext } from '@shared/routine-hold'
import type { RoutineRun } from '@shared/routines'
import type { BotWorkRequestEntry, ThreadEntry, ToolEntry } from '@shared/thread'
import {
  startTestHost,
  type TestHost,
  type TestHostOptions,
  type TestPort,
} from '../testing/harness'
import { tempFolder } from '../testing/temp'

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

type EventOf<T extends HostEvent['type']> = Extract<HostEvent, { type: T }>

function last<T extends HostEvent['type']>(
  window: TestPort,
  type: T,
  check: (event: EventOf<T>) => boolean = () => true,
): EventOf<T> | undefined {
  return window.events.findLast(
    (event): event is EventOf<T> => event.type === type && check(event as EventOf<T>),
  )
}

async function start(options: TestHostOptions = {}): Promise<{ host: TestHost; window: TestPort }> {
  const host = await startTestHost({
    agentEnv: { FAKE_AGENT_SCENARIO: 'permission' },
    ...options,
  })
  hosts.push(host)
  return { host, window: host.connect() }
}

interface Run {
  window: TestPort
  botId: string | null
  routineId: string
  run(): RoutineRun
  /** The Bot's ledger row of the run. */
  work(): BotRequest
}

/** Starts a routine whose agent requests approval for a command. */
async function startRun(
  window: TestPort,
  options: { bot?: boolean; project?: string; fullAccess?: boolean } = {},
): Promise<Run> {
  const bot =
    options.bot === false
      ? null
      : await window.request('bots.create', {
          name: 'Issues',
          handle: 'issues',
          agentId: 'fake-agent',
        })
  expect(bot?.mainSessionId ?? null).toBeNull()
  const routine = await window.request('routines.create', {
    name: 'Triage',
    prompt: 'Look at the new issues',
    agentId: 'fake-agent',
    projectPath: options.project ?? null,
    botId: bot?.id ?? null,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: options.fullAccess ? 'commands' : 'read', web: false },
    ...(options.fullAccess ? { permissionMode: 'full-access' as const } : {}),
    timeLimitMinutes: 15,
    keptRunSessions: 100,
  })
  const { id } = await window.request('routines.runNow', { routineId: routine.id })
  return {
    window,
    botId: bot?.id ?? null,
    routineId: routine.id,
    run: () => last(window, 'routine.run', (event) => event.run.id === id)!.run,
    work: () => last(window, 'bot.request', (event) => event.request.botId === bot?.id)!.request,
  }
}

async function waitingRun(
  window: TestPort,
  options: { bot?: boolean; asks?: number; project?: string } = {},
) {
  const started = await startRun(window, options)
  await window.until(() => started.run().status === 'waiting')
  if (started.botId) await window.until(() => last(window, 'bot.request') !== undefined)
  const runSession = started.run().sessionId!
  await window.until(() => window.summary(runSession)?.permissionCount === (options.asks ?? 1))
  await window.open(runSession)
  return { ...started, runSession }
}

const isCard = (entry: ThreadEntry): entry is BotWorkRequestEntry =>
  entry.kind === 'bot_work_request'
const asked = (entry: ThreadEntry): entry is ToolEntry =>
  entry.kind === 'tool' && entry.permission !== null

/** The Bot's chat, which the card opened, and the cards in it. */
async function botChat(started: Run, cards = 1) {
  const { window } = started
  await window.until(() => started.work().status === 'waiting_user')
  const chat = started.work().escalatedSessionId
  if (!chat) throw new Error('No card was raised in the chat')
  await window.open(chat)
  await window.until(() => window.entries(chat).filter(isCard).length === cards)
  const all = () => window.entries(chat).filter(isCard)
  return {
    chat,
    cards: all,
    closed: () => window.until(() => all().every((card) => card.permission === null)),
  }
}

const attentions = (host: TestHost) =>
  host.sent.filter((message) => message.type === 'host:attention' && message.kind === 'permission')
const badge = (host: TestHost) => host.sent.findLast((message) => message.type === 'host:badge')
const waiting = (host: TestHost) =>
  host.sent.findLast((message) => message.type === 'host:waiting')?.sessions

it("asks in the Bot's chat, though nobody opened it, and runs on once allowed there", async () => {
  const { host, window } = await start()
  const started = await waitingRun(window)
  const { chat, cards, closed } = await botChat(started)
  const [card] = cards()
  expect(card).toMatchObject({
    workSessionId: started.runSession,
    toolTitle: 'Run pnpm test --filter login',
    permissionResult: null,
  })
  expect(started.work()).toMatchObject({ escalatedEntryId: card!.id })

  // Two places show it, but it is one request.
  expect(attentions(host)).toHaveLength(1)
  expect(badge(host)).toMatchObject({ count: 1 })
  expect(Object.keys(waiting(host) ?? {})).toEqual([started.runSession])
  expect(window.summary(chat)?.permissionCount).toBe(0)

  // yuyu: A stale click must not settle the relayed card or its original request.
  const version = card!.permission!.version
  expect(version).toBeGreaterThan(0)
  await expect(
    window.request('permissions.respond', {
      sessionId: chat,
      requestId: card!.permission!.requestId,
      version: version! + 1,
      optionId: 'reject-once',
    }),
  ).rejects.toMatchObject({ code: 'not_found' })
  await window.request('permissions.respond', {
    sessionId: chat,
    requestId: card!.permission!.requestId,
    version,
    optionId: 'allow-once',
  })
  await window.until(() => started.run().status === 'succeeded')
  await window.until(() => started.work().status === 'delivered')
  await closed()
  expect(cards()[0]).toMatchObject({ permissionResult: { optionId: 'allow-once' } })
  expect(window.entries(started.runSession).filter(asked)).toEqual([])
  expect(started.work()).toMatchObject({ escalatedEntryId: null, waitingTitle: null })
  expect(badge(host)).toMatchObject({ count: 0 })
})

it.each(['session', 'card'])(
  'takes the first of two answers, given on the %s, and closes both places',
  async (first) => {
    const { window } = await start()
    const started = await waitingRun(window)
    const { chat, cards, closed } = await botChat(started)
    const { requestId } = cards()[0]!.permission!

    const places = [started.runSession, chat]
    if (first === 'card') places.reverse()
    const answers = await Promise.allSettled(
      ['reject-once', 'allow-once'].map((optionId, index) =>
        window.request('permissions.respond', { sessionId: places[index]!, requestId, optionId }),
      ),
    )
    expect(answers.map((answer) => answer.status)).toEqual(['fulfilled', 'rejected'])
    expect(answers[1]).toMatchObject({ reason: { data: { reason: ALREADY_ANSWERED } } })
    await window.until(() => started.run().status === 'succeeded')
    await closed()
    expect(cards()[0]).toMatchObject({ permissionResult: { optionId: 'reject-once' } })
    expect(window.entries(started.runSession).filter(asked)).toEqual([])
  },
)

it("asks in the Bot's chat for a run in a project too", async () => {
  const { host, window } = await start()
  const started = await waitingRun(window, { project: host.project })
  const { chat, cards } = await botChat(started)
  await window.request('permissions.respond', {
    sessionId: chat,
    requestId: cards()[0]!.permission!.requestId,
    optionId: 'allow-once',
  })
  await window.until(() => started.run().status === 'succeeded')
})

it('raises a card for each of the requests asked at once', async () => {
  const { host, window } = await start({
    agentEnv: { FAKE_AGENT_SCENARIO: 'parallel-permissions' },
  })
  const started = await waitingRun(window, { asks: 3 })
  const { chat, cards, closed } = await botChat(started, 3)
  expect(badge(host)).toMatchObject({ count: 3 })
  for (const card of cards()) {
    expect(started.run().status).toBe('waiting')
    await window.request('permissions.respond', {
      sessionId: chat,
      requestId: card.permission!.requestId,
      optionId: 'allow-once',
    })
  }
  await window.until(() => started.run().status === 'succeeded')
  await closed()
})

it('closes the card when the run is stopped', async () => {
  const { window } = await start()
  const started = await waitingRun(window)
  const { cards, closed } = await botChat(started)
  await window.request('routines.cancelRun', { runId: started.run().id })
  await window.until(() => started.run().status === 'cancelled')
  await window.until(() => started.work().status === 'cancelled')
  await closed()
  expect(cards()[0]).toMatchObject({ permissionResult: 'cancelled' })
  expect(started.work()).toMatchObject({ escalatedEntryId: null, waitingTitle: null })
})

it('closes the card when the run is out of time', async () => {
  const { window } = await start({ routineTimings: { minuteMs: 100 } })
  const started = await waitingRun(window)
  const { cards, closed } = await botChat(started)
  await window.until(() => started.run().status === 'timed_out')
  await window.until(() => started.work().status === 'failed')
  await closed()
  expect(cards()[0]).toMatchObject({ permissionResult: 'cancelled' })
  expect(started.work()).toMatchObject({ escalatedEntryId: null, waitingTitle: null })
})

it.each(['quits', 'crashes'])(
  'ends the work when the host %s, and asks again next run',
  async (how) => {
    let userDataPath = await tempFolder('kettu-bot-routine-')
    const first = await start({ userDataPath })
    const started = await waitingRun(first.window)
    const { chat } = await botChat(started)
    const workId = started.work().id
    if (how === 'crashes') {
      // What is on disk while the run waits is all that a crash leaves.
      const saved = path.join(userDataPath, 'state', 'routines.json')
      await vi.waitFor(
        async () => expect(await readFile(saved, 'utf8')).toContain(started.routineId),
        3_000,
      )
      const left = await tempFolder('kettu-bot-routine-crash-')
      await cp(userDataPath, left, {
        recursive: true,
        // The live host can rename a pending write between directory listing and copy.
        filter: (src) => !src.endsWith('.tmp'),
      })
      userDataPath = left
    }
    await first.host.stop()

    const { window } = await start({ userDataPath })
    const { requests } = await window.request('bots.list', undefined)
    expect(requests.find((request) => request.id === workId)).toMatchObject({
      status: 'failed',
      escalatedEntryId: null,
      escalatedSessionId: null,
      waitingTitle: null,
    })
    await window.open(chat)
    const open = () => window.entries(chat).filter((entry) => isCard(entry) && entry.permission)
    expect(open()).toEqual([])

    const { id } = await window.request('routines.runNow', { routineId: started.routineId })
    await window.until(() => {
      const request = last(window, 'bot.request')?.request
      return request?.source.runId === id && request.status === 'waiting_user'
    })
    await window.until(() => open().length === 1)
  },
)

it('answers a plain command when the agent has no native Full access mode', async () => {
  const { window, host } = await start()
  const { run } = await startRun(window, { bot: false, fullAccess: true })
  await window.until(() => run().status === 'succeeded')
  const sessionId = run().sessionId!
  await window.open(sessionId)
  expect(window.entries(sessionId)).toContainEqual(
    expect.objectContaining({
      kind: 'tool',
      permission: null,
      permissionResult: { optionId: 'allow-once', kind: 'allow_once', by: 'routine' },
    }),
  )
  expect(attentions(host)).toHaveLength(0)
})

it('distinguishes a missing Full access mode from a narrower or unknown one', async () => {
  const { window } = await start()
  // Use a read-only run to capture a pending permission for the context formatter.
  const { runSession, run } = await waitingRun(window, { bot: false })
  const [saved] = (await window.request('routines.list', undefined)).routines
  const routine = { ...saved!, permissionMode: 'full-access' as const }
  const session = window.thread(runSession).session
  const entry = window.entries(runSession).find(asked)!
  const permission = entry.permission!
  const mode = session.config.find((option) => option.category === 'mode')!
  const offered = { ...mode, choices: [...mode.choices!, { value: 'yolo', name: 'Full access' }] }
  const alias = { ...mode, choices: [...mode.choices!, { value: ' ByPass ', name: 'Custom' }] }

  expect(routineApprovalContext(routine, session, permission)).toBe('no-full-access-mode')
  for (const config of [
    [offered],
    [{ ...offered, value: 'yolo' }],
    [alias],
    [{ ...alias, value: ' ByPass ' }],
    [{ ...mode, value: 'plan' }],
    [{ ...mode, choices: [] }],
    [],
  ]) {
    expect(routineApprovalContext(routine, { ...session, config }, permission)).toBeNull()
  }
  const held = { ...routine, hold: { outside: false, level: 'read' as const } }
  expect(routineApprovalContext(held, session, permission)).toBeNull()
  const ranked = { agentId: 'claude-code' as const }
  expect(
    routineApprovalContext({ ...routine, ...ranked }, { ...session, ...ranked }, permission),
  ).toBeNull()
  expect(routineApprovalContext(routine, session, { ...permission, mustAsk: true })).toBeNull()
  expect(
    routineApprovalContext(routine, session, { ...permission, risk: 'destructive' }),
  ).toBeNull()
  expect(routineApprovalContext({ ...routine, activeRun: null }, session, permission)).toBeNull()
  const edited = { ...routine, updatedAt: run().startedAt! + 1 }
  expect(routineApprovalContext(edited, session, permission)).toBeNull()

  await window.request('permissions.respond', {
    sessionId: runSession,
    requestId: permission.requestId,
    optionId: 'reject-once',
  })
  await window.until(() => run().status === 'succeeded')
  expect(window.thread(runSession).byId[entry.id]).toMatchObject({
    permission: null,
    permissionResult: { optionId: 'reject-once' },
  })
})

it('asks only in the session of a run whose routine has no Bot', async () => {
  const { host, window } = await start()
  const started = await waitingRun(window, { bot: false })
  const [request] = window.entries(started.runSession).filter(asked)
  const [routine] = (await window.request('routines.list', undefined)).routines
  const session = window.thread(started.runSession).session
  const permission = request!.permission!
  expect(routineApprovalContext(routine, session, permission)).toBe('read')
  for (const permissionMode of ['ask', 'accept-edits', 'auto'] as const) {
    const preset = { ...routine!, permissionMode }
    expect.soft(routineApprovalContext(preset, session, permission), permissionMode).toBeNull()
  }
  expect(attentions(host)).toHaveLength(1)
  expect(badge(host)).toMatchObject({ count: 1 })
  await window.request('permissions.respond', {
    sessionId: started.runSession,
    requestId: permission.requestId,
    optionId: 'allow-once',
  })
  await window.until(() => started.run().status === 'succeeded')
  expect(window.thread(started.runSession).byId[request!.id]).toMatchObject({
    permission: null,
    permissionResult: { optionId: 'allow-once' },
  })
  expect(last(window, 'bot.request')).toBeUndefined()
})
