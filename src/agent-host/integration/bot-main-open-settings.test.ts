// End-to-end host regression tests for Bot main conversation visibility (`bots.show` /
// `sessions.show` -> `SessionManager.showing` -> `open_settings`) covering #7064 and #3825.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveShownBotChatSession, type BotView } from '@shared/bots'
import { FrontBotTracker } from '@shared/front-sessions'
import { FakeAppServer, turn } from '../testing/fake-app-server'
import { startTestHost, type TestHost } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

interface SettingsToolsHandle {
  call(
    caller: { sessionId: string; project: string },
    name: string,
    input: unknown,
  ): Promise<{
    content: Array<{ type: string; text?: string }>
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }>
}

function getSettingsTools(host: TestHost): SettingsToolsHandle {
  return (host.host as unknown as { settingsTools: SettingsToolsHandle }).settingsTools
}

async function startBotHost() {
  const server = new FakeAppServer()
  const turns: { threadId: string; turnId: string }[] = []
  server.on('turn/start', (params, self) => {
    const turnId = self.nextTurnId()
    turns.push({ threadId: params.threadId as string, turnId })
    return { turn: turn(turnId) }
  })
  const host = await startTestHost({ fakeAppServer: server })
  hosts.push(host)
  const window = host.connect()
  await window.request('projects.add', { path: host.project })
  const bot = await window.request('bots.create', {
    name: 'Roles Steward',
    handle: 'roles-steward',
    agentId: 'codex',
    grants: [],
  })
  return { host, window, bot, server, turns }
}

async function replyingBot() {
  const { host, window, bot, server, turns } = await startBotHost()
  const other = host.connect({ id: 'desktop-2', name: 'Other', browser: true })
  const main = await window.request('bots.sendMain', { botId: bot.id, text: 'Reply when ready' })
  const patience = { timeout: 10_000 }
  await vi.waitFor(() => expect(turns).toHaveLength(1), patience)
  const run = turns[0]!
  server.notify('turn/started', { ...run, turn: turn(run.turnId) })
  const badges = () =>
    other.events.flatMap((event) =>
      event.type === 'bot.changed' && event.bot.id === bot.id ? [event.bot.unread] : [],
    )
  const finish = async () => {
    server.notify('item/completed', {
      ...run,
      item: { type: 'agentMessage', id: 'reply', text: 'Ready' },
    })
    server.notify('turn/completed', { ...run, turn: turn(run.turnId, 'completed') })
    await vi.waitFor(() => expect(badges().at(-1)).toBe(true), patience)
  }
  return { host, window, main, badges, finish, patience }
}

describe('Bot chat unread events across windows', () => {
  it('withdraws the shown chat while a new chat is pending and until its first message', async () => {
    const { host, window, main, finish, badges } = await replyingBot()
    const botId = main.bot.id
    const front = new FrontBotTracker()
    const show = async (bot: BotView, chatId?: string, starting = false) => {
      const chatSessionId = resolveShownBotChatSession(
        bot,
        chatId ? { [botId]: chatId } : {},
        starting ? { [botId]: true } : {},
      )
      const sent: Promise<unknown>[] = []
      const sessionIds = chatSessionId ? [chatSessionId] : []
      sent.push(window.request('sessions.show', { sessionIds, focused: true }))
      front.sync({
        hostId: null,
        botId,
        chatSessionId,
        send: (_, params) => {
          const pending = window.request('bots.show', { ...params, opened: false })
          sent.push(pending)
          return pending
        },
      })
      await Promise.all(sent)
    }
    const showing = () => host.host.sessions.showing(main.sessionId)
    await show(main.bot)
    expect(showing()).toHaveLength(1)
    await show(main.bot, undefined, true)
    expect.soft(showing()).toEqual([])
    const blank = await window.request('bots.newChat', { botId })
    await show(blank.bot, blank.chatId)
    expect(showing()).toEqual([])
    await finish()
    await show(blank.bot, blank.chatId)
    expect(host.host.sessions.isSessionUnread(main.sessionId)).toBe(true)
    const next = await window.request('bots.sendChat', { botId, chatId: blank.chatId, text: 'Hi' })
    await show(next.bot, blank.chatId)
    expect(host.host.sessions.showing(next.sessionId)).toHaveLength(1)
    expect(showing()).toEqual([])
    expect(badges().at(-1)).toBe(true)
  })

  it('clears the other window badge without answering the pending decision', async () => {
    const { host, window, main, finish, badges, patience } = await replyingBot()
    const { sessionId } = main
    const sessions = host.host.sessions
    const card = sessions.decisionCreated(sessionId, {
      title: 'Choose',
      context: 'Which option?',
      options: ['A', 'B'].map((id) => ({
        id,
        label: id,
        summary: id,
        then: id,
        preview: { kind: 'artifact', artifactId: id, artifactVersion: 1 },
      })),
      compare: 'side',
      blocking: false,
      fallbackMarkdown: 'A or B',
      fallbackImages: [],
      blobs: [],
    })
    expect(card?.status).toBe('waiting')
    await finish()
    const before = sessions.summary(sessionId)
    expect(before).toMatchObject({ attention: 'permission', permissionCount: 1 })
    const show = () => window.request('bots.show', { botId: main.bot.id, chatSessionId: sessionId })
    await show()
    expect(sessions.isSessionUnread(sessionId)).toBe(false)
    expect(sessions.summary(sessionId)).toMatchObject({
      attention: 'permission',
      permissionCount: 1,
    })
    await vi.waitFor(() => expect(badges().at(-1)).toBe(false), patience)
    const count = badges().length
    await show()
    expect(badges()).toHaveLength(count)
  })
})

describe('Bot main chat open_settings desktop window matching (#7064)', () => {
  it('opens settings when a desktop window shows the Bot main chat and fails cleanly when none does', async () => {
    const { host, window, bot } = await startBotHost()
    const settingsTools = getSettingsTools(host)
    const { sessionId } = await window.request('bots.sendMain', {
      botId: bot.id,
      text: 'Open custom roles settings',
    })

    // Without bots.show or sessions.show, open_settings reports no desktop window.
    expect(host.host.sessions.showing(sessionId)).toEqual([])
    const noWindow = await settingsTools.call(
      { sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(noWindow.isError).toBeUndefined()
    expect(noWindow.structuredContent?.opened).toBe(false)
    expect(noWindow.content[0]?.text).toContain(
      'No Yuyu Code desktop window shows this session now',
    )

    // Local desktop window showing the Bot via bots.show opens Settings > Roles > Custom roles.
    await window.request('bots.show', { botId: bot.id, chatSessionId: sessionId })
    expect(host.host.sessions.showing(sessionId)).toHaveLength(1)

    const openedLocal = await settingsTools.call(
      { sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(openedLocal.structuredContent?.opened).toBe(true)
    expect(
      window.events.some(
        (event) =>
          event.type === 'settings.open' &&
          event.section === 'roles' &&
          event.item === null &&
          event.row === 'roles-custom',
      ),
    ).toBe(true)

    // Resetting the main topic clears stale shownChats on the moved-out session so the new
    // main session immediately matches the foreground window while the retired one does not.
    await window.request('bots.resetMain', { botId: bot.id })
    expect(host.host.sessions.showing(sessionId)).toEqual([])

    const nextMain = await window.request('bots.sendMain', {
      botId: bot.id,
      text: 'Open custom roles in new topic',
    })
    const openedNext = await settingsTools.call(
      { sessionId: nextMain.sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(openedNext.structuredContent?.opened).toBe(true)

    // Opening a new sibling chat and sending its first message from the showing window binds the
    // new chat session before any follow-up bots.show / sessions.show round-trip arrives.
    const { chatId } = await window.request('bots.newChat', { botId: bot.id })
    await window.request('bots.show', { botId: bot.id })
    const sibling = await window.request('bots.sendChat', {
      botId: bot.id,
      chatId,
      text: 'Open custom roles in sibling chat',
    })
    const openedSibling = await settingsTools.call(
      { sessionId: sibling.sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(openedSibling.structuredContent?.opened).toBe(true)

    // Leaving the Bot workbench stops matching that desktop window.
    await window.request('bots.show', { botId: null })
    const afterLeave = await settingsTools.call(
      { sessionId: sibling.sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(afterLeave.structuredContent?.opened).toBe(false)

    // A mobile device (browser absent) viewing the Bot is not a desktop window.
    const phone = host.connect({ id: 'phone-1', name: 'Phone' })
    await phone.request('bots.show', { botId: bot.id, chatSessionId: sibling.sessionId })
    const phoneOnly = await settingsTools.call(
      { sessionId: sibling.sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(phoneOnly.structuredContent?.opened).toBe(false)

    // A paired remote desktop (browser: true) viewing the Bot receives host-scoped settings.open.
    const remoteDesktop = host.connect({ id: 'desktop-2', name: 'Workstation', browser: true })
    await remoteDesktop.request('bots.show', { botId: bot.id, chatSessionId: sibling.sessionId })
    const openedRemote = await settingsTools.call(
      { sessionId: sibling.sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(openedRemote.structuredContent?.opened).toBe(true)
    expect(
      remoteDesktop.events.some(
        (event) =>
          event.type === 'settings.open' &&
          event.section === 'roles' &&
          event.row === 'roles-custom',
      ),
    ).toBe(true)

    remoteDesktop.disconnect()
    phone.disconnect()
    const afterDisconnect = await settingsTools.call(
      { sessionId: sibling.sessionId, project: host.project },
      'open_settings',
      { id: 'agents.user-roles' },
    )
    expect(afterDisconnect.structuredContent?.opened).toBe(false)
  })
})
