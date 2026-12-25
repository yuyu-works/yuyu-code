// The level of the work a Bot's chat sends out, on a whole host: it follows who set off the turn that
// sends it, as of when the call comes in.
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotRemoteCall, BotRequest } from '@shared/bots'
import type { HostBridgeCall } from '@shared/host-dispatch'
import type { FromSession } from '@shared/thread'
import type { BotTools } from '../bots/tools'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })
const PATIENT = { timeout: 15_000 } // the defaults are short on a busy runner

const FAR = 'b'.repeat(32)

let home: TestHost | null = null

afterEach(async () => {
  await home?.stop()
  home = null
})

/** Calls a tool as the agent of the session would. */
async function callTool(
  host: TestHost,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [server] = host.host.artifactService.servers(sessionId, host.project)
  if (!server || server.type !== 'http') throw new Error('Expected an HTTP MCP server')
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const { result, error } = (await response.json()) as {
    result?: { isError?: boolean; content: unknown; structuredContent?: Record<string, unknown> }
    error?: { message: string }
  }
  if (!result || result.isError) {
    throw new Error(`${name}: ${error?.message ?? JSON.stringify(result?.content)}`)
  }
  return result.structuredContent ?? {}
}

/** A host with a Bot that holds Full access on another computer and, unless told otherwise, here. */
async function setup({ here = true } = {}) {
  const sent: Extract<BotRemoteCall, { kind: 'dispatch_session' }>[] = []
  /** What was said to sessions on the other computer. */
  const said: Extract<HostBridgeCall, { kind: 'send_session' }>[] = []
  let held: { reached: () => void; answer: Promise<void> } | null = null
  const userDataPath = await tempFolder('kettu-bot-level-')
  const devBox = {
    hostId: FAR,
    name: 'DevBox',
    platform: process.platform,
    online: true,
    self: false,
    projects: [{ path: '/srv/api', name: 'api' }],
    agents: [{ id: 'fake-agent', name: 'Fake Agent', ready: true }],
    load: null,
  }
  const host = await startTestHost({
    userDataPath,
    hostBridge: async (call) => {
      switch (call.kind) {
        case 'list_targets':
          return { ok: true, data: [devBox] }
        case 'inspect_session': {
          const summary = {
            id: call.sessionId,
            title: 'Work there',
            agentId: 'fake-agent',
            origin: 'bot_work',
            bot: { botId: bot.id, role: 'work' },
            projectPath: '/srv/api',
            status: 'ready',
            createdAt: 1,
            updatedAt: 1,
          }
          const now = { mode: { id: 'ask', name: 'Ask' }, workLevel: 'commands' }
          return { ok: true, data: { summary, ...now, lastReply: null, choices: {}, held: false } }
        }
        case 'send_session':
          said.push(call)
          return { ok: true, data: { delivered: 'sent' } }
        default:
          return { ok: false, code: 'failed', message: `No answer for ${call.kind}` }
      }
    },
    onBotRemoteCall: async (call) => {
      if (call.kind === 'list_targets') {
        const wait = held
        held = null
        wait?.reached()
        await wait?.answer
        return { ok: true, data: [devBox] }
      }
      if (call.kind === 'dispatch_session') {
        sent.push(call)
        const sessionId = `far-${sent.length}`
        return { ok: true, data: { sessionId, branch: `yuyu/${sessionId}` } }
      }
      return { ok: false, code: 'failed', message: `No answer for ${call.kind}` }
    },
  })
  home = host
  const window = host.connect()
  await window.request('projects.add', { path: host.project })
  const bot = await window.request('bots.create', {
    name: 'dev',
    handle: 'dev',
    agentId: 'fake-agent',
    chatLevel: 'full',
    grants: [
      { kind: 'computer', hostId: FAR, level: 'full' },
      ...(here ? [{ kind: 'computer' as const, hostId: null, level: 'full' as const }] : []),
    ],
    limits: {
      maxConcurrent: null,
      maxDaily: null,
      timeLimitMinutes: 60,
      maxUnattendedRounds: null,
    },
  })
  const write = (text: string) => window.request('bots.sendMain', { botId: bot.id, text })
  const { sessionId: main } = await write('Look at the queue')
  await afterTurn(host, window, main, 'owner')
  /** Opens a chat of the user's own beside the main one. */
  const openOwn = async () => {
    const { chatId } = await window.request('bots.newChat', { botId: bot.id })
    const text = 'Look at the queue'
    const { sessionId } = await window.request('bots.sendChat', { botId: bot.id, chatId, text })
    await afterTurn(host, window, sessionId, 'owner')
    return sessionId
  }

  /** The work of that title, as the ledger has it once it has started. */
  const workOf = (title: string) =>
    vi.waitFor(() => {
      const db = new DatabaseSync(path.join(userDataPath, 'state', 'bots.db'), { readOnly: true })
      try {
        const rows = db.prepare('SELECT json FROM requests').all() as { json: string }[]
        const requests = rows.map((row) => JSON.parse(row.json) as BotRequest)
        const work = requests.find((item) => item.title === title)
        expect(work?.sessionId).toBeTruthy()
        return work!
      } finally {
        db.close()
      }
    }, PATIENT)
  /** Starts work out of a chat, here or on the other computer, and gives its level. */
  const start = async (chat: string, title: string, args: Record<string, unknown> = {}) => {
    await callTool(host, chat, 'start_session', { title, prompt: title, ...args })
    return (await workOf(title)).level
  }
  /** Has the next look at the other computer wait: `reached` once it does, until `answer`. */
  const holdFar = () => {
    let answer = () => {}
    const reached = new Promise<void>((resolve) => {
      held = { reached: resolve, answer: new Promise((done) => (answer = done)) }
    })
    return { reached, answer: () => answer() }
  }
  const HERE = { project: host.project }
  const THERE = { host: FAR, project: 'api' }
  /**
   * Work here that goes on, so that no report of it sets off a turn of the chat meanwhile. It has a
   * project of its own, since work that writes in the same folder takes turns.
   */
  const goingOnHere = async () => {
    const folder = await tempFolder('kettu-bot-level-')
    const added = await window.request('projects.add', { path: folder })
    return { project: added.path, prompt: '/requests --hold 60000' }
  }
  return {
    ...{ host, window, bot, main, openOwn, sent, said, write, workOf, start, holdFar, goingOnHere },
    HERE,
    THERE,
  }
}

/** Waits until who set off the chat's last turn is `origin` and that turn is over. */
async function afterTurn(host: TestHost, window: TestPort, chat: string, origin: string) {
  await vi.waitFor(() => expect(host.host.sessions.turnOrigin(chat)).toBe(origin), PATIENT)
  await window.untilStatus(chat, 'ready')
}

/** Tells the chat of work that ended, as Kettu does. */
const report = (
  host: TestHost,
  chat: string,
  from: Partial<FromSession>,
  text = 'The work has ended.',
) =>
  host.host.sessions.queue(chat, [{ type: 'text', text }], undefined, undefined, undefined, {
    kettu: true,
    from: { sessionId: 'some-work', title: 'Some work', ...from },
  })

it.each(['main', 'own'] as const)(
  'gives work the level of the turn that sends it in the %s chat',
  async (which) => {
    const { host, window, main, openOwn, sent, start, goingOnHere, THERE } = await setup()
    const chat = which === 'main' ? main : await openOwn()
    const both = async (title: string, args: Record<string, unknown> = {}) => {
      const levels = [
        await start(chat, `${title} here`, { ...(await goingOnHere()), ...args }),
        await start(chat, `${title} there`, { ...THERE, ...args }),
      ]
      return [...levels, sent.at(-1)!.permissionMode === 'full-access']
    }
    expect(await both('Mine')).toEqual(['full', 'full', true])

    await report(host, chat, { outside: true, ceiling: 'commands' })
    await afterTurn(host, window, chat, 'outside')
    expect(await both('Known')).toEqual(['commands', 'commands', false])

    // Whatever mode the agent asks for, and with nothing said of the work it hears about.
    await report(host, chat, { outside: true })
    await vi.waitFor(() => expect(host.host.sessions.turnCeiling(chat)).toBeUndefined(), PATIENT)
    await window.untilStatus(chat, 'ready')
    expect(await both('Unknown', { mode: 'bypassPermissions' })).toEqual(['read', 'read', false])

    // The user's own work reports in a turn of theirs, and what they write is theirs.
    await report(host, chat, {})
    await afterTurn(host, window, chat, 'unattended')
    expect(await both('Own report')).toEqual(['full', 'full', true])
  },
)

it('goes by the turn the call came in with, whatever the chat is in when it is answered', async () => {
  const { host, window, main, write, workOf, start, holdFar, HERE, THERE } = await setup()
  await report(host, main, { outside: true, ceiling: 'commands' })
  await afterTurn(host, window, main, 'outside')

  // The user writes while the call still waits for the other computer.
  let far = holdFar()
  const theirs = start(main, 'Theirs', THERE)
  await far.reached
  await write('Carry on')
  await afterTurn(host, window, main, 'owner')
  far.answer()
  expect(await theirs).toBe('commands')

  // The user's own work stays theirs when the chat hears of someone else's before it starts.
  far = holdFar()
  const mine = start(main, 'Mine', HERE)
  await far.reached
  await report(host, main, { outside: true, ceiling: 'write' })
  await afterTurn(host, window, main, 'outside')
  far.answer()
  expect(await mine).toBe('full')
  const { sessionId } = await workOf('Mine')
  expect(host.host.sessions.turnCeiling(sessionId!)).toBeNull()

  // It ends, and what the chat sends out on hearing of it is the user's as well.
  await vi.waitFor(() => expect(host.host.sessions.turnCeiling(main)).toBeNull(), PATIENT)
  await window.untilStatus(main, 'ready')
  expect(await start(main, 'Next', HERE)).toBe('full')
})

it('goes by that turn as well once the user has answered its card', async () => {
  const { host, window, bot, main, write, workOf, start } = await setup({ here: false })
  const added = await window.request('projects.add', { path: await tempFolder('kettu-ungranted-') })
  const project = { project: added.path }
  // A turn that goes on for a while, so that its call opens the card before it ends.
  await report(host, main, { outside: true, ceiling: 'write' }, '/requests --hold 3000')
  const theirs = start(main, 'Theirs', project)
  const card = await vi.waitFor(() => {
    const [ask] = host.host.sessions.pendingBotTargetAsks(bot.id)
    expect(ask).toMatchObject({ sessionId: main, level: 'write' })
    return ask!
  }, PATIENT)

  // The card stays when the turn ends. Before they answer it, the user writes and gives the Bot
  // Full access to the project.
  await afterTurn(host, window, main, 'outside')
  await write('Go ahead')
  await afterTurn(host, window, main, 'owner')
  const grant = { kind: 'project', hostId: null, path: added.path, level: 'full' } as const
  await window.request('bots.update', {
    botId: bot.id,
    changes: { grants: [...bot.grants, grant] },
  })
  await window.request('sessions.answerBotTargetAccess', {
    sessionId: main,
    entryId: card.entryId,
    decision: 'allow_permanent',
    projectPaths: [added.path],
  })
  await theirs
  expect(await workOf('Theirs')).toMatchObject({ level: 'write', turnCeiling: 'write' })
  expect(await start(main, 'Mine', project)).toBe('full')
})

it.each([
  ['start_session', 'write'],
  ['send_message', 'read'],
] as const)(
  'asks with a card for what %s of such a turn needs, whatever the user has written since',
  async (name, level) => {
    const { host, window, bot, main, write } = await setup({ here: false })
    const added = await window.request('projects.add', { path: await tempFolder('kettu-asks-') })
    const { id } = await window.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: added.path,
      prompt: [{ type: 'text', text: 'Hello' }],
    })
    await window.untilStatus(id, 'ready')
    await report(host, main, { outside: true, ceiling: 'write' })
    await afterTurn(host, window, main, 'outside')
    const { botTools } = host.host as unknown as { botTools: BotTools }
    const ask = botTools.requestForDispatch.bind(botTools)
    vi.spyOn(botTools, 'requestForDispatch').mockImplementationOnce(async (...args) => {
      await write('Carry on')
      await afterTurn(host, window, main, 'owner')
      return ask(...args)
    })
    const starts = { project: added.path, title: 'Theirs', prompt: 'Theirs' }
    const input = name === 'start_session' ? starts : { id, text: 'Theirs' }
    const call = callTool(host, main, name, input).catch(() => 'declined')
    const { entryId } = await vi.waitFor(() => {
      const [asked] = host.host.sessions.pendingBotTargetAsks(bot.id)
      expect(asked).toMatchObject({ sessionId: main, level })
      return asked!
    }, PATIENT)
    const answer = { sessionId: main, entryId, decision: 'decline' as const }
    await window.request('sessions.answerBotTargetAccess', answer)
    expect(await call).toBe('declined')
  },
)

it('leaves work that can do more than the turn to the user, here and on another computer', async () => {
  const { host, window, main, said, write, workOf, start, goingOnHere, THERE } = await setup()
  expect(await start(main, 'Mine', await goingOnHere())).toBe('full')
  expect(await start(main, 'Mine there', THERE)).toBe('full')
  const here = { id: (await workOf('Mine')).sessionId! }
  const there = { host: FAR, id: (await workOf('Mine there')).sessionId! }
  const tell = (work: Record<string, unknown>) =>
    callTool(host, main, 'send_message', { ...work, text: 'One more thing' })

  await report(host, main, { outside: true, ceiling: 'commands' })
  await afterTurn(host, window, main, 'outside')
  for (const work of [here, { ...here, now: true }, there]) {
    await expect(tell(work)).rejects.toThrow('Tell the user')
  }
  const other = { ...here, mode: 'ask', text: 'One more thing' }
  await expect(callTool(host, main, 'switch_session_agent', other)).rejects.toThrow('Tell the user')
  expect(said).toEqual([])
  expect(host.host.sessions.turnOrigin(here.id)).toBe('unattended')
  expect(await start(main, 'Theirs there', THERE)).toBe('commands')
  await tell({ host: FAR, id: (await workOf('Theirs there')).sessionId! })
  expect(said).toHaveLength(1)
  expect((await workOf('Theirs there')).reportCeiling).toBe('commands')

  await write('Tell them')
  await afterTurn(host, window, main, 'owner')
  expect(await tell(here)).toMatchObject(here)
  expect(await tell(there)).toMatchObject({ id: there.id, delivered: 'sent' })
  expect(said).toHaveLength(2)
})

it.each(['main', 'own'] as const)(
  'takes into the %s chat only what the user set off on another computer',
  async (which) => {
    const { host, window, main, openOwn, workOf, start, HERE } = await setup()
    const chat = which === 'main' ? main : await openOwn()
    const devBox = host.connect({ id: 'c'.repeat(32), name: 'DevBox', hostId: FAR })
    const send = (text: string, mark: Pick<FromSession, 'ceiling' | 'outside'>, now = false) =>
      devBox.request('sessions.toolSend', {
        sessionId: chat,
        text,
        from: { sessionId: 'there', title: 'There', hostId: FAR, hostName: 'DevBox', ...mark },
        ...(now ? { now } : {}),
      })
    /** What is in the chat, and what still waits to go in. */
    const held = async () => {
      const { entries, session } = await window.request('sessions.snapshot', { sessionId: chat })
      const waiting = [...session.queue, ...host.host.sessions.pendingInterSessionOf(chat)]
      return { entries, waiting }
    }
    const before = await held()
    for (const mark of [{ outside: true }, { outside: true, ceiling: 'read' }] as const) {
      await expect(send('Theirs', mark)).rejects.toThrow('handoff_to_bot')
      await expect(send('Theirs', mark, true)).rejects.toThrow('handoff_to_bot')
    }
    expect(await held()).toEqual(before)
    expect(host.host.sessions.turnOrigin(chat)).toBe('owner')

    // It still hears of the work it sent out in such a turn.
    await report(host, chat, { outside: true, ceiling: 'commands' })
    await afterTurn(host, window, chat, 'outside')
    await start(chat, 'Theirs', HERE)
    const { sessionId } = await workOf('Theirs')
    const hears = (entry: object) =>
      vi.waitFor(async () => {
        expect((await held()).entries).toContainEqual(expect.objectContaining(entry))
      }, PATIENT)
    await hears({ from: expect.objectContaining({ sessionId, outside: true }) })

    for (const [text, mark] of [
      ['Mine', {}],
      ['Mine too', { ceiling: null }],
    ] as const) {
      await send(text, mark)
      await hears({ content: [{ type: 'text', text }] })
    }
  },
)

it('answers for work as the turn that does, on another computer too', async () => {
  const { host, window, bot, main, workOf, start } = await setup({ here: false })
  const added = await window.request('projects.add', { path: await tempFolder('kettu-asking-') })
  const grant = { kind: 'project', hostId: null, path: added.path, level: 'write' } as const
  const grants = [...bot.grants, grant]
  await window.request('bots.update', { botId: bot.id, changes: { grants } })
  expect(await start(main, 'Mine', { project: added.path, prompt: '/permission' })).toBe('write')
  const work = (await workOf('Mine')).sessionId!
  const requestId = await vi.waitFor(() => {
    const [asked] = host.host.sessions.pendingRequests(work)
    expect(asked).toBeDefined()
    return asked!.id
  }, PATIENT)
  const seen = () => [host.host.sessions.turnOrigin(work), host.host.sessions.turnCeiling(work)]

  // The Bot's own computer says whose turn answers.
  const devBox = host.connect({ id: 'c'.repeat(32), name: 'DevBox', hostId: FAR })
  const from = { sessionId: 'chat', title: 'Chat', outside: true, ceiling: 'read' } as const
  const declined = { sessionId: work, requestId, optionId: 'reject-once' }
  const late = devBox.request('sessions.toolRespondPermission', { ...declined, from })
  await expect(late).rejects.toThrow('Tell the user')
  expect(seen()).toEqual(['unattended', undefined])

  await report(host, main, { outside: true, ceiling: 'write' })
  await afterTurn(host, window, main, 'outside')
  await callTool(host, main, 'answer_work_request', declined)
  expect(seen()).toEqual(['outside', 'write'])
})
