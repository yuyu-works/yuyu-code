import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { botChats, type BotView } from '@shared/bots'
import { sessionKey } from '@shared/session-keys'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import {
  inboxSenderHostKey,
  inboxUndoQueue,
  openInboxItem,
  useInboxUiStore,
} from '@renderer/features/inbox/inbox-store'
import { resetInboxRequestsStore } from '@renderer/features/inbox/use-requests'
import { useOverviewNavBadge } from '@renderer/features/overview/overview-nav-badge'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import * as narrow from '@renderer/features/shell/narrow'
import { botKey } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useRemindersStore } from '@renderer/stores/reminders'
import { useRoutinesStore } from '@renderer/stores/routines'
import * as sessions from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const card: AgentInboxItem = {
  id: 'pair',
  sessionId: 'session-pair',
  kind: 'hand_off',
  renderKind: 'question',
  title: 'Two questions',
  taskTitle: 'Choose directions',
  createdAt: 3,
  updatedAt: 3,
  unread: false,
  status: 'open',
  items: [
    { id: 'one', title: 'First', choices: [{ id: 'left', title: 'Left' }] },
    { id: 'two', title: 'Second', choices: [{ id: 'right', title: 'Right' }] },
  ],
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  sessions.useSessionsStore.getState().setAll([])
  useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
  useRemindersStore.setState({ byId: {}, openBySession: {} })
  useAgentInboxStore.setState({ byId: { pair: card }, hosts: { pair: null }, loaded: true })
  vi.spyOn(narrow, 'useNarrowWindow').mockReturnValue(false)
  vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  expect(openInboxItem(card.id, null, card.sessionId)).toBe(true)
  render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
})

afterEach(() => {
  cleanup()
  inboxUndoQueue.clearForTest()
  resetInboxRequestsStore()
  vi.restoreAllMocks()
  useOverviewUiStore.setState(useOverviewUiStore.getInitialState())
  useInboxUiStore.setState(useInboxUiStore.getInitialState())
  useAgentInboxStore.setState(useAgentInboxStore.getInitialState())
})

it.each(['Enter', 'blur'])('omits a custom answer cleared with %s', async (end) => {
  const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue(card)
  const first = within(screen.getByRole('radiogroup', { name: 'First' }))
  const edit = (name: string, value: string) => {
    fireEvent.click(first.getByRole('radio', { name }))
    const input = first.getByRole('textbox')
    fireEvent.change(input, { target: { value } })
    return input
  }
  fireEvent.blur(edit('Write a note', 'Old answer'))
  const input = edit('Old answer', '')
  if (end === 'Enter') fireEvent.keyDown(input, { key: 'Enter' })
  else fireEvent.blur(input)
  fireEvent.click(screen.getByRole('radio', { name: 'Right' }))
  fireEvent.click(screen.getByRole('button', { name: /^Send (1 now|answers)$/ }))
  await act(async () => inboxUndoQueue.flushNow())
  expect(answer).toHaveBeenCalledExactlyOnceWith(card.id, {
    items: [{ itemId: 'two', choiceId: 'right' }],
  })
})

it('disables Later while a partial reply awaits its receipt', async () => {
  const pending = Promise.withResolvers<AgentInboxItem>()
  const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockReturnValue(pending.promise)
  const later = () => screen.getByRole('button', { name: 'Later' })
  fireEvent.click(screen.getByRole('radio', { name: 'Right' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send 1 now' }))
  const queued = later().hasAttribute('disabled')
  let flushed!: Promise<void>
  act(() => {
    flushed = inboxUndoQueue.flushNow()
  })
  expect(answer).toHaveBeenCalledTimes(1)
  const inFlight = later().hasAttribute('disabled')
  await act(async () => {
    pending.resolve(card)
    await flushed
  })
  expect({ queued, inFlight }).toEqual({ queued: true, inFlight: true })
  expect(later().hasAttribute('disabled')).toBe(false)
})

describe('dispatched bot_work rows in Overview and Overview Inbox', () => {
  const HOST_B = 'b'.repeat(32)
  const HOST_C = 'c'.repeat(32)

  async function setupBotWork(topology: 'one-host' | 'three-hosts', mode: 'report' | 'hand_off') {
    cleanup()
    seedStores()
    await settle()
    const baseBot = useBotsStore.getState().byId['release-bot']!
    const baseMain = sessions.useSessionsStore.getState().byId['bot-main']!
    const baseWork = sessions.useSessionsStore.getState().byId.running!
    const now = Date.now()

    const botHostId = topology === 'three-hosts' ? HOST_C : null
    const workHostId = topology === 'three-hosts' ? HOST_B : null
    const homeBotId = botKey(botHostId, baseBot.id)
    const mainSessionId = botHostId ? sessionKey(botHostId, 'bot-main') : 'bot-main'
    const workSessionId = workHostId ? sessionKey(workHostId, 'work-1') : 'work-1'
    const mainProject = botHostId ? onHost(botHostId, '/bot') : '/bot'
    const workProject = workHostId ? onHost(workHostId, '/work') : '/work'

    useHostsStore.setState({
      status: {
        self: {
          name: 'Host A',
          hostId: 'host-a',
          platform: 'darwin',
          version: '0.2.21',
          model: '',
        },
        hosts:
          topology === 'three-hosts'
            ? [
                {
                  id: HOST_B,
                  name: 'Host B',
                  platform: 'linux',
                  connection: { state: 'online', relay: 'self' },
                  lastOnlineAt: now,
                } as never,
                {
                  id: HOST_C,
                  name: 'Host C',
                  platform: 'linux',
                  connection: { state: 'online', relay: 'self' },
                  lastOnlineAt: now,
                } as never,
              ]
            : [],
        plainTextKey: false,
        keyFailed: false,
      },
    })

    const homeBot: BotView = {
      ...baseBot,
      id: homeBotId,
      mainSessionId,
      chats: [{ ...botChats(baseBot)[0]!, sessionId: mainSessionId }],
      unread: false,
    }
    useBotsStore.setState({
      byId: { [homeBotId]: homeBot },
      homes: { [homeBotId]: botHostId },
      requestsById: {},
    })

    const mainSession = {
      ...baseMain,
      id: mainSessionId,
      title: 'Bot main chat',
      projectPath: mainProject,
      origin: 'bot_main' as const,
      bot: { botId: homeBotId, botName: homeBot.name, role: 'main' as const },
      status: mode === 'report' ? ('awaiting_permission' as const) : ('ready' as const),
      attention: mode === 'report' ? ('permission' as const) : ('none' as const),
      permissionCount: mode === 'report' ? 1 : 0,
      archivedAt: null,
      updatedAt: now - 1_000,
    }
    const workSession = {
      ...baseWork,
      id: workSessionId,
      title: 'Dispatched work session',
      projectPath: workProject,
      origin: 'bot_work' as const,
      bot: { botId: homeBotId, botName: homeBot.name, role: 'work' as const },
      status: 'ready' as const,
      attention: 'none' as const,
      permissionCount: 0,
      archivedAt: null,
      updatedAt: now,
    }

    sessions.useSessionsStore.getState().setAll([mainSession, workSession])
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRemindersStore.setState({ byId: {}, openBySession: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useOverviewUiStore.getState().resetForTests()
    useInboxUiStore.setState(useInboxUiStore.getInitialState())
    openOverview()

    const item: AgentInboxItem = {
      id: `work-${mode}`,
      sessionId: workSessionId,
      botId: botKey(workHostId, baseBot.id),
      sender: { kind: 'bot', id: baseBot.id },
      agentId: 'codex',
      kind: mode,
      renderKind: mode === 'hand_off' ? 'question' : 'report',
      title: mode === 'hand_off' ? 'Approve dispatched deploy' : 'Dispatched report ready',
      context: 'Details from dispatched work.',
      taskTitle: 'Dispatched work session',
      projectPath: workProject,
      createdAt: now,
      updatedAt: now,
      unread: true,
      status: 'open',
    }
    useAgentInboxStore.setState({
      byId: { [item.id]: item },
      hosts: { [item.id]: workHostId },
      mutedByHost: {},
      supportsV2ByHost: { local: true },
      loadedHosts: { local: true },
      loaded: true,
    })

    return {
      mainSessionId,
      workSessionId,
      workSenderKey: inboxSenderHostKey(workHostId, { kind: 'bot', id: baseBot.id }),
    }
  }

  function NavBadge() {
    const badge = useOverviewNavBadge()
    return <span data-testid="ov-badge">{`${badge.waiting}:${badge.unread}`}</span>
  }

  it.each(['one-host', 'three-hosts'] as const)(
    'keeps a dispatched bot_work report visible in Overview Inbox while the Bot main chat waits (%s)',
    async (topology) => {
      const { mainSessionId, workSenderKey } = await setupBotWork(topology, 'report')
      useOverviewUiStore.getState().setTab('inbox')
      const { container } = render(
        <TooltipProvider>
          <NavBadge />
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()

      const waitingRows = [
        ...container.querySelectorAll('[data-group="waiting"] [data-inbox-item]'),
      ]
      expect(waitingRows.map((el) => el.getAttribute('data-inbox-item'))).toEqual([
        `session:${mainSessionId}`,
      ])

      const workRow = container.querySelector(
        `[data-group="news"] [data-inbox-sender="${workSenderKey}"]`,
      )
      expect(workRow).not.toBeNull()
      expect(workRow?.textContent).toContain('Dispatched report ready')
      expect(screen.getByTestId('ov-badge').textContent).toMatch(/^1:/)
    },
  )

  it.each(['one-host', 'three-hosts'] as const)(
    'does not duplicate a dispatched bot_work hand_off onto the idle Bot main chat or double-count waiting (%s)',
    async (topology) => {
      const { mainSessionId, workSessionId } = await setupBotWork(topology, 'hand_off')
      useOverviewUiStore.getState().setTab('overview')
      const { container } = render(
        <TooltipProvider>
          <NavBadge />
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()

      expect(screen.getByTestId('ov-badge').textContent).toBe('1:0')
      const overviewActiveKeys = [
        ...container.querySelectorAll('.k-ov-group:not(.k-ov-group--idle) [data-overview-row]'),
      ].map((el) => el.getAttribute('data-overview-row'))
      expect(overviewActiveKeys).toContain(`session:${workSessionId}`)
      expect(overviewActiveKeys).not.toContain(`session:${mainSessionId}`)

      act(() => useOverviewUiStore.getState().setTab('inbox'))
      await settle()
      const waitingKeys = [
        ...container.querySelectorAll('[data-group="waiting"] [data-inbox-item]'),
      ].map((el) => el.getAttribute('data-inbox-item'))
      expect(waitingKeys).toEqual([`session:${workSessionId}`])
    },
  )

  it('does not merge an archived unloaded bot_work sender into the Bot main chat waiting group', async () => {
    const { mainSessionId, workSessionId, workSenderKey } = await setupBotWork(
      'one-host',
      'hand_off',
    )
    // Mark the dispatched message read, then unload its archived bot_work session from the store.
    const existing = useAgentInboxStore.getState().byId['work-hand_off']!
    useAgentInboxStore.setState({
      byId: {
        [existing.id]: { ...existing, unread: false, sessionArchived: true },
      },
    })
    const mainSession = sessions.useSessionsStore.getState().byId[mainSessionId]!
    sessions.useSessionsStore.setState({ byId: { [mainSessionId]: mainSession } })
    expect(sessions.useSessionsStore.getState().byId[workSessionId]).toBeUndefined()

    useOverviewUiStore.getState().setTab('overview')
    const { container } = render(
      <TooltipProvider>
        <NavBadge />
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()

    const overviewActiveKeys = [
      ...container.querySelectorAll('.k-ov-group:not(.k-ov-group--idle) [data-overview-row]'),
    ].map((el) => el.getAttribute('data-overview-row'))
    expect(overviewActiveKeys).not.toContain(`session:${mainSessionId}`)

    act(() => useOverviewUiStore.getState().setTab('inbox'))
    await settle()
    const waitingKeys = [
      ...container.querySelectorAll('[data-group="waiting"] [data-inbox-item]'),
    ].map((el) => el.getAttribute('data-inbox-item'))
    expect(waitingKeys).not.toContain(`session:${mainSessionId}`)
    expect(waitingKeys).toEqual([`inbox:${workSenderKey}`])
  })
})
