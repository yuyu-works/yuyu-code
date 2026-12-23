// The level of the work a Bot's chat sends out, on a whole host: it follows who set off the turn that
// sends it, as of when the call comes in.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotRemoteCall, BotRequest } from '@shared/bots'
import type { FromSession } from '@shared/thread'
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
  let held: { reached: () => void; answer: Promise<void> } | null = null
  const userDataPath = await tempFolder('kettu-bot-level-')
  const host = await startTestHost({
    userDataPath,
    onBotRemoteCall: async (call) => {
      if (call.kind === 'list_targets') {
        const wait = held
        held = null
        wait?.reached()
        await wait?.answer
        const target = {
          hostId: FAR,
          name: 'DevBox',
          platform: process.platform,
          online: true,
          self: false,
          projects: [{ path: '/srv/api', name: 'api' }],
          agents: [{ id: 'fake-agent', name: 'Fake Agent', ready: true }],
          load: null,
        }
        return { ok: true, data: [target] }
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

  /** The work of that title, as the ledger has it once it has started. */
  const workOf = (title: string) =>
    vi.waitFor(async () => {
      const file = await readFile(path.join(userDataPath, 'state', 'bots-requests.json'), 'utf8')
      const { requests } = JSON.parse(file) as { requests: BotRequest[] }
      const work = requests.find((item) => item.title === title)
      expect(work?.sessionId).toBeTruthy()
      return work!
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
  return { host, window, bot, main, sent, write, workOf, start, holdFar, goingOnHere, HERE, THERE }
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
    const { host, window, bot, main, sent, start, goingOnHere, THERE } = await setup()
    let chat = main
    if (which === 'own') {
      const { chatId } = await window.request('bots.newChat', { botId: bot.id })
      const text = 'Look at the queue'
      const opened = await window.request('bots.sendChat', { botId: bot.id, chatId, text })
      chat = opened.sessionId
      await afterTurn(host, window, chat, 'owner')
    }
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
