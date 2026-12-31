// Render smoke tests for Inbox:
// - Opens every message kind (multi-item, failed repeat, hand_off, default_chosen, report, Bot,
//   due reminder, all-clear, empty, narrow) in English and Chinese.
// - Verifies sidebar entry is hidden when there are no messages (even with blocking requests)
//   and appears as soon as the first message arrives, returning to Sessions when the last is removed.
// - Verifies partial multi-item send, 6-second Undo (cancel & failure rollback), and auto-advance.

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import type { SessionReminder } from '@shared/session-reminders'
import type { ToolEntry } from '@shared/thread'
import { notifyInboxMessageArrived } from '@renderer/features/inbox/inbox-notify'
import { RequestBar } from '@renderer/features/inbox/request-bar'
import { resetInboxRequestsStore, useInboxRequests } from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { NARROW_WINDOW } from '@renderer/features/shell/narrow'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import * as bridge from '@renderer/lib/host'
import { learnLocalSessions } from '@renderer/lib/host'
import { useTasksStore } from '@renderer/stores/tasks'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import InboxPage from '@renderer/features/inbox/inbox-page'
import { InboxSenderList } from '@renderer/features/inbox/inbox-sidebar-list'
import {
  inboxSenderHostKey,
  inboxUndoQueue,
  openInboxItem,
  resolveItemSender,
  useInboxUiStore,
} from '@renderer/features/inbox/inbox-store'
import { buildInboxSenders } from '@renderer/features/inbox/senders-model'
import { ActivityBar } from '@renderer/features/sidebar/activity-bar'
import { OverviewBadgeSource, useSidebarNav } from '@renderer/features/sidebar/sidebar-nav'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useRemindersStore } from '@renderer/stores/reminders'
import * as sessions from '@renderer/stores/sessions'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openOverview, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const ITEMS: AgentInboxItem[] = [
  {
    id: 'msg-items',
    sessionId: 'running',
    routineId: 'rt-triage',
    sender: { kind: 'routine', id: 'rt-triage' },
    agentId: 'codex',
    kind: 'hand_off',
    renderKind: 'question',
    title: '3 feedback items for you',
    intro: 'Reviewed 41 items; 3 need a call.',
    context:
      'Reviewed 41 items; 3 need a call.\n\n1. **DST offset**\n2. **Import crash**\n3. **Weekly home**',
    taskTitle: 'Feedback triage',
    createdAt: 1_770_000_600_000,
    updatedAt: 1_770_000_600_000,
    unread: true,
    status: 'open',
    finished: { steps: 12, durationMs: 6 * 60_000 },
    items: [
      {
        id: 'dst',
        title: 'Reminder fires early after DST',
        tag: 'Impact',
        context: 'Uses `+24h` in `src/reminders/schedule.ts`.',
        choices: [
          { id: 'fix', title: 'Fix now', recommended: true },
          { id: 'v15', title: 'Move to 1.5' },
          { id: 'skip', title: 'Ignore' },
        ],
      },
      {
        id: 'crash',
        title: 'Crash importing 5,000 rows',
        tag: 'Screenshots',
        context: 'Same OOM as `#212`.',
        choices: [
          { id: 'merge', title: 'Merge into #212', recommended: true },
          { id: 'separate', title: 'Track separately' },
        ],
      },
      {
        id: 'weekly',
        title: 'Weekly view on home',
        tag: 'Product',
        choices: [
          { id: 'opt', title: 'Make it an option', recommended: true },
          { id: 'default', title: 'Make default' },
        ],
      },
    ],
  },
  {
    id: 'msg-fail',
    sessionId: 'waiting',
    routineId: 'rt-store',
    sender: { kind: 'routine', id: 'rt-store' },
    agentId: 'claude-code',
    kind: 'failed',
    renderKind: 'question',
    title: 'App Store Connect session expired',
    context: 'Session expired on Dec 26 at 16:00 (HTTP 401). Sign in again to resume.',
    taskTitle: 'Store review check',
    times: 3,
    createdAt: 1_770_000_500_000,
    updatedAt: 1_770_000_500_000,
    unread: true,
    status: 'open',
    link: { label: 'Open App Store Connect', url: 'https://appstoreconnect.apple.com' },
    suggestions: ['Signed in, retry now', 'Pause for a week'],
  },
  {
    id: 'msg-handoff',
    sessionId: 'finished',
    routineId: 'rt-deps',
    sender: { kind: 'routine', id: 'rt-deps' },
    agentId: 'codex',
    kind: 'hand_off',
    renderKind: 'question',
    title: 'Renew npm token before Tuesday',
    context: '1. Create an Automation token\n2. Store as `npm-publish`\n3. Click Done',
    taskTitle: 'Dependency watch',
    createdAt: 1_770_000_400_000,
    updatedAt: 1_770_000_400_000,
    unread: true,
    status: 'open',
    link: { label: 'npmjs.com', url: 'https://www.npmjs.com', subtitle: 'Access Tokens' },
  },
  {
    id: 'msg-report',
    sessionId: 'pinned',
    agentId: 'claude-code',
    kind: 'report',
    renderKind: 'report',
    title: '11 dependencies can upgrade directly',
    context:
      '## Summary\n\n| Package | Now | Latest |\n|---|---|---|\n| charts | 3.8.1 | 4.0.2 |\n\n```ts\nconst ok = true\n```',
    taskTitle: 'Weekly upgrade check',
    createdAt: 1_770_000_300_000,
    updatedAt: 1_770_000_300_000,
    unread: true,
    status: 'open',
    suggestions: ['Merge the 11 upgrades', 'Upgrade charts too'],
    artifacts: [{ id: 'art_upgrade', title: 'Upgrade checklist', kind: 'document', version: 2 }],
    finished: {
      steps: 41,
      durationMs: 51 * 60_000,
      pullRequests: [{ url: 'https://github.com/org/repo/pull/97', repo: 'org/repo', number: 97 }],
    },
  },
  {
    id: 'msg-chosen',
    sessionId: 'child',
    agentId: 'claude-code',
    kind: 'default_chosen',
    renderKind: 'pick',
    title: 'Kept old setting keys until 1.5',
    context: 'Renamed 14 settings and kept aliases so upgrades never lose state.',
    taskTitle: 'Rename settings keys',
    createdAt: 1_770_000_200_000,
    updatedAt: 1_770_000_200_000,
    unread: false,
    status: 'open',
    options: [
      { id: 'keep', title: 'Keep until 1.5', summary: 'No lost settings', recommended: true },
      { id: 'drop', title: 'Delete now', summary: 'Cleaner code' },
    ],
  },
]

beforeEach(() => {
  seedStores()
  useOverviewUiStore.getState().resetForTests()
  inboxUndoQueue.clearForTest()
  useInboxUiStore.setState({
    pendingMessage: null,
    visibleMessage: null,
    selectedSenderKey: null,
    allClearShown: false,
    narrowOpened: false,
    heldUnreadSenderKey: null,
    heldNewsSenderKey: null,
    seenCollapsed: false,
    sentReplies: {},
    drafts: {},
    itemPicks: {},
    optimisticCommits: [],
    undoBanner: null,
    busyBySender: {},
    requestCardOpen: false,
    pendingRequest: null,
    requestCardHasUndo: false,
    activeRequestKey: null,
    enlargedDecision: null,
    inboxToast: null,
  })
  useAgentInboxStore.setState({
    answer: useAgentInboxStore.getInitialState().answer,
    byId: {},
    hosts: {},
    mutedByHost: {},
    loadedHosts: { local: true },
    supportsV2ByHost: { local: true },
    loaded: true,
  })
  useRemindersStore.setState({ byId: {}, openBySession: {} })
  openOverview()
})

afterEach(() => {
  inboxUndoQueue.clearForTest()
  cleanup()
  vi.restoreAllMocks()
  resetInboxRequestsStore()
  useAgentInboxStore.setState({ byId: {}, hosts: {}, loadedHosts: {}, loaded: false })
})

describe('Inbox replies before close', () => {
  const later = {
    senderKey: 'sender',
    messageKey: 'b',
    bannerLabel: 'Later',
    bannerKind: 'later',
    overlay: { kind: 'later', itemId: 'b', until: 100 },
    commit: async () => {},
    onError: vi.fn(),
  } as const
  const offline = async () => {
    throw new Error('offline')
  }
  const reply = {
    ...later,
    messageKey: 'a',
    draftKey: 'question-a',
    savedDraft: 'answer',
    bannerKind: 'done',
    overlay: { kind: 'done', itemId: 'a', answer: { text: 'answer' }, label: 'answer', at: 1 },
    commit: offline,
  } as const

  it('reports the snooze error without leaving a reply behind', async () => {
    const onError = vi.fn()
    useInboxUiStore.getState().scheduleCommit({ ...later, commit: offline, onError })
    await inboxUndoQueue.flushNow()
    expect(onError).toHaveBeenCalledOnce()
    await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
  })

  it('keeps a restored draft across an unrelated successful snooze', async () => {
    const ui = useInboxUiStore.getState()
    ui.scheduleCommit(reply)
    await inboxUndoQueue.flushNow()
    ui.scheduleCommit(later)
    await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(false)
    expect(useInboxUiStore.getState().drafts[reply.draftKey]).toBe('answer')
  })

  it('signals a new version only for edits to restored text and clears it on deletion', async () => {
    const ui = useInboxUiStore.getState()
    const events: boolean[] = []
    const unsubscribe = inboxUndoQueue.subscribeWork((pending) => events.push(pending))
    try {
      ui.scheduleCommit(reply)
      await inboxUndoQueue.flushNow()
      ui.setDraft('b', 'other')
      ui.setDraft(reply.draftKey, 'revised')
      ui.setDraft(reply.draftKey, 'revised')
      expect(events).toEqual([true, true])
      ui.setDraft(reply.draftKey, '')
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
      expect(events.at(-1)).toBe(false)
    } finally {
      unsubscribe()
    }
  })

  it('retains only picks actually restored and drops each custom answer separately', async () => {
    const ui = useInboxUiStore.getState()
    const pick = { text: 'custom', label: 'custom' }
    ui.scheduleCommit({ ...reply, savedPicks: { one: pick, two: pick, three: pick } })
    ui.setDraft(reply.draftKey, 'new')
    ui.setItemPick('a', 'three', { text: 'new', label: 'new' })
    await inboxUndoQueue.flushNow()
    ui.setItemPick('a', 'one', null)
    await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(false)
    ui.setItemPick('a', 'two', null)
    await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
  })

  it('keeps the second failed reply when the first is retried successfully', async () => {
    const ui = useInboxUiStore.getState()
    ui.scheduleCommit(reply)
    ui.scheduleCommit({ ...reply, draftKey: 'question-b' })
    await inboxUndoQueue.flushNow()
    ui.setDraft(reply.draftKey, '')
    ui.scheduleCommit({ ...reply, commit: async () => {} })
    await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(false)
    ui.setDraft('question-b', '')
    await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
  })

  it.each([0, 2])('drops the input after the answer while mark-read waits (%i)', async (index) => {
    await applyLanguage('en')
    const item = ITEMS[index]!
    useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
    const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue(item)
    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    const read = Promise.withResolvers<void>()
    const mark = vi.spyOn(sessions, 'markSessionUnread').mockReturnValue(read.promise)
    const input = document.querySelector<HTMLInputElement>('.k-ib-reply__input')!
    const states: boolean[] = []
    const off = inboxUndoQueue.subscribeWork((_, hasInput) => states.push(hasInput))
    try {
      fireEvent.change(input, { target: { value: 'typed' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await act(async () => {
        void inboxUndoQueue.flushNow()
      })
      expect(answer).toHaveBeenCalledOnce()
      expect(mark).toHaveBeenCalled()
      expect(states.at(-1)).toBe(false)
    } finally {
      read.resolve()
      await act(async () => {
        await inboxUndoQueue.flushNow()
      })
      off()
    }
  })

  it.each(['steer', 'complete', 'late', 'early', 'edited'])(
    'uses reminder delivery as the end of the reply (%s)',
    async (mode) => {
      await applyLanguage('en')
      const reminder: SessionReminder = {
        id: 'deploy',
        sessionId: 'pinned',
        note: 'Check logs',
        at: 4000,
        setAt: 1000,
        updatedAt: 4000,
        status: 'due',
        dueAt: 4000,
      }
      useRemindersStore.setState({
        byId: { deploy: reminder },
        openBySession: { pinned: reminder },
      })
      render(
        <TooltipProvider>
          <InboxPage />
        </TooltipProvider>,
      )
      await settle()
      const steer = Promise.withResolvers<void>()
      const receipt = Promise.withResolvers<{ sent: boolean }>()
      const states: boolean[] = []
      const off = inboxUndoQueue.subscribeWork((_, hasInput) => states.push(hasInput))
      const agents = window.kettu.agents
      const request = vi.fn(async (method: string) => {
        if (method === 'sessions.queue') {
          if (mode === 'steer' || mode === 'complete') return { itemId: 'queued' }
          throw Object.assign(new Error('timeout'), { code: 'timeout' })
        }
        if (method === 'sessions.steer' && mode === 'steer') return steer.promise
        if (method === 'sessions.checkSend')
          return mode === 'early' ? { sent: true } : receipt.promise
        if (method === 'reminders.complete') throw new Error('completion failed')
        return {}
      })
      Object.assign(window.kettu, { agents: { request } })
      try {
        const input = document.querySelector<HTMLInputElement>('.k-ib-reply__input')!
        fireEvent.change(input, { target: { value: mode } })
        fireEvent.keyDown(input, { key: 'Enter' })
        await act(async () => {
          void inboxUndoQueue.flushNow()
        })
        await settle()
        expect(request.mock.calls.map((call) => call[0])).toContain('sessions.queue')
        if (mode === 'steer') {
          expect(request.mock.calls.map((call) => call[0])).toContain('sessions.steer')
          expect(states.at(-1)).toBe(false)
        } else if (mode === 'late' || mode === 'edited') {
          const key = Object.keys(useInboxUiStore.getState().drafts)[0]!
          expect(useInboxUiStore.getState().drafts[key]).toBe(mode)
          if (mode === 'edited') act(() => useInboxUiStore.getState().setDraft(key, 'newer'))
          await act(async () => {
            receipt.resolve({ sent: true })
          })
          if (mode === 'edited') {
            expect(useInboxUiStore.getState().drafts[key]).toBe('newer')
            await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(false)
            return
          }
        }
        expect(useInboxUiStore.getState().drafts).toEqual({})
        await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
      } finally {
        steer.resolve()
        receipt.resolve({ sent: true })
        await act(async () => {
          await inboxUndoQueue.flushNow()
        })
        off()
        Object.assign(window.kettu, { agents })
      }
    },
  )

  it.each([
    ['report', '', false],
    ['report', 'half written', true],
    ['hand_off', 'half written', true],
    ['hand_off', 'half written', false],
  ] as const)(
    'keeps suggestions separate from typed replies (%s, %s, %s)',
    async (kind, draft, success) => {
      await applyLanguage('en')
      const suggestion = 'Apply these upgrades'
      const item = { ...ITEMS[kind === 'report' ? 3 : 2]!, suggestions: [suggestion] }
      useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
      const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer')
      if (success) answer.mockResolvedValue(item)
      else answer.mockRejectedValue(new Error('offline'))
      render(
        <TooltipProvider>
          <InboxPage />
        </TooltipProvider>,
      )
      await settle()
      const input = document.querySelector<HTMLInputElement>('.k-ib-reply__input')!
      if (draft) fireEvent.change(input, { target: { value: draft } })
      const states: boolean[] = []
      const off = inboxUndoQueue.subscribeWork((_, hasInput) => states.push(hasInput))
      try {
        fireEvent.click(screen.getByText(suggestion))
        await act(async () => {
          await inboxUndoQueue.flushNow()
        })
        expect(answer.mock.calls[0]?.[1]).toEqual({ text: suggestion })
        expect(Object.values(useInboxUiStore.getState().drafts)).toEqual(draft ? [draft] : [])
        expect(states).not.toContain(true)
        await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
      } finally {
        off()
      }
    },
  )

  it.each([
    ['report', false],
    ['report', true],
    ['hand_off', false],
    ['hand_off', true],
  ] as const)(
    'shows the same draft after reopening a suggested answer (%s, failed: %s)',
    async (kind, failed) => {
      await applyLanguage('en')
      const suggestion = 'Apply these upgrades'
      const item = {
        ...ITEMS[kind === 'report' ? 3 : 2]!,
        unread: false,
        suggestions: [suggestion],
      }
      const typed = 'My own follow-up'
      const answers: unknown[] = []
      const original = bridge.hostAt
      vi.spyOn(bridge, 'hostAt').mockImplementation((...args) => {
        if (args[1] !== 'agentInbox.answer') return original(...args)
        const { answer } = args[2] as { answer: unknown }
        answers.push(answer)
        if (failed && answers.length === 1) return Promise.reject(new Error('offline'))
        const at = Date.now()
        return Promise.resolve({
          item: { ...item, status: 'done', updatedAt: at, done: { answer, at, label: suggestion } },
        } as never)
      })
      useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
      render(
        <TooltipProvider>
          <InboxSenderList variant="activity" />
          <InboxPage />
        </TooltipProvider>,
      )
      await settle()
      const input = () => document.querySelector<HTMLInputElement>('.k-ib-reply__input')!
      const reopen = async () => {
        const key = inboxSenderHostKey(null, resolveItemSender(item))
        fireEvent.click(document.querySelector<HTMLButtonElement>(`[data-inbox-sender="${key}"]`)!)
        await settle()
      }
      const finish = async () => {
        await act(async () => {
          await inboxUndoQueue.flushNow()
        })
        await settle()
      }
      fireEvent.change(input(), { target: { value: typed } })
      if (failed) {
        fireEvent.keyDown(input(), { key: 'Enter' })
        await finish()
        await reopen()
        expect(input().value).toBe(typed)
        await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(false)
      }
      fireEvent.click(screen.getByText(suggestion))
      await finish()
      expect(answers).toEqual(
        failed ? [{ text: typed }, { text: suggestion }] : [{ text: suggestion }],
      )
      expect(useAgentInboxStore.getState().byId[item.id]?.status).toBe('done')
      await reopen()
      expect(input().value).toBe(typed)
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(!failed)
      fireEvent.change(input(), { target: { value: '' } })
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
    },
  )

  it('waits for immediate replies and tracks the restored text until it is cleared', async () => {
    await applyLanguage('en')
    const item = ITEMS.find((value) => value.kind === 'report')!
    useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
    const send = Promise.withResolvers<never>()
    vi.spyOn(useAgentInboxStore.getState(), 'answer').mockReturnValueOnce(send.promise)
    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    const input = screen.getByPlaceholderText('Reply') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'ship' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    const closing = inboxUndoQueue.flushBeforeClose()
    await settle()
    await act(async () => {
      send.reject(new Error('offline'))
    })
    expect(input.value).toBe('ship')
    await expect(closing).resolves.toBe(false)
    fireEvent.change(input, { target: { value: '' } })
    await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
  })
})

describe.each(['en', 'zh-CN'] as const)('Inbox (%s)', (locale) => {
  it('renders empty state without errors', async () => {
    applyLanguage(locale)
    render(
      <TooltipProvider>
        <InboxSenderList variant="activity" />
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    expect(document.querySelector('[data-kettu-region="inbox-empty"]')).toBeTruthy()
  })

  it('translates only built-in failure text without changing what the host sent', async () => {
    await applyLanguage(locale)
    const source = locale === 'en' ? 'zh-CN' : 'en'
    const item: AgentInboxItem = {
      ...ITEMS.find((m) => m.id === 'msg-fail')!,
      title: i18n.t('yuyu:turnFailure.generic', { lng: source }),
      autoGenerated: true,
      unread: false,
    }
    const original = item.title
    useAgentInboxStore.setState({
      byId: { [item.id]: item },
      hosts: { [item.id]: null },
      loaded: true,
    })
    expect(openInboxItem(item.id)).toBe(true)
    const { container } = render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    expect(container.querySelector('.k-ib-read__title')?.textContent).toBe(
      i18n.t('yuyu:turnFailure.generic', { lng: locale }),
    )
    expect(useAgentInboxStore.getState().byId[item.id]?.title).toBe(original)
  })

  it('opens every message kind (items, failed, hand_off, report, default_chosen, bot) without crashing', async () => {
    applyLanguage(locale)
    const bot = useBotsStore.getState().byId['release-bot']!
    const botItem: AgentInboxItem = {
      id: 'msg-bot',
      sessionId: bot.mainSessionId ?? 'bot-main',
      botId: bot.id,
      sender: { kind: 'bot', id: bot.id },
      agentId: 'codex',
      kind: 'report',
      renderKind: 'report',
      title: 'Import test flaked again',
      taskTitle: bot.name,
      createdAt: 1_770_000_250_000,
      updatedAt: 1_770_000_250_000,
      unread: true,
      status: 'open',
    }
    const allItems = [...ITEMS, botItem]
    useAgentInboxStore.setState({
      byId: Object.fromEntries(allItems.map((i) => [i.id, i])),
      hosts: Object.fromEntries(allItems.map((i) => [i.id, null])),
      loadedHosts: { local: true },
      supportsV2ByHost: { local: true },
      loaded: true,
    })

    render(
      <TooltipProvider>
        <InboxSenderList variant="activity" />
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()

    // 1. Multi-item message opens first in To do without duplicating fallback context.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('3 feedback items for you')
    expect(document.querySelectorAll('[data-sub-item]')).toHaveLength(3)
    expect(document.querySelectorAll('.k-ib-open')).toHaveLength(1)

    // 2. Failed repeat message renders error box and repeat suffix in list.
    const failRow = document.querySelector<HTMLButtonElement>(
      `[data-inbox-sender="${inboxSenderHostKey(null, { kind: 'routine', id: 'rt-store' })}"]`,
    )!
    fireEvent.click(failRow)
    await settle()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'App Store Connect session expired',
    )
    expect(document.querySelector('[data-kettu-region="inbox-error"]')).toBeTruthy()

    // 3. Hand-off message renders link in attachments and Done + Later in fixed dock.
    const handRow = document.querySelector<HTMLButtonElement>(
      `[data-inbox-sender="${inboxSenderHostKey(null, { kind: 'routine', id: 'rt-deps' })}"]`,
    )!
    fireEvent.click(handRow)
    await settle()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Renew npm token before Tuesday',
    )
    expect(document.querySelector('[data-kettu-region="inbox-dock"]')).toBeTruthy()

    // 4. Report message renders Markdown table, PR, and artifact rows.
    const reportRow = document.querySelector<HTMLButtonElement>(
      `[data-inbox-sender="${inboxSenderHostKey(null, { kind: 'session', id: 'pinned' })}"]`,
    )!
    fireEvent.click(reportRow)
    await settle()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      '11 dependencies can upgrade directly',
    )
    expect(document.querySelectorAll('.k-ib-att')).toHaveLength(2)

    // 5. default_chosen renders side-by-side cards.
    const chosenRow = document.querySelector<HTMLButtonElement>(
      `[data-inbox-sender="${inboxSenderHostKey(null, { kind: 'session', id: 'child' })}"]`,
    )!
    fireEvent.click(chosenRow)
    await settle()
    expect(document.querySelector('[data-kettu-region="inbox-chosen"]')).toBeTruthy()

    // 6. Bot message opens Bot live chat directly (no "Open session" button).
    const botRow = document.querySelector<HTMLButtonElement>(
      `[data-inbox-sender="${inboxSenderHostKey(null, { kind: 'bot', id: bot.id })}"]`,
    )!
    fireEvent.click(botRow)
    await settle()
    expect(document.querySelector('.k-ib-open')).toBeNull()
  })
})

describe('Overview entry visibility, partial items, 6s undo, and auto-advance', () => {
  it('always keeps Overview entry visible in Activity bar and Classic nav even with zero messages', async () => {
    applyLanguage('en')
    await settle()
    useSessionsStore.setState((s) => ({
      byId: {
        waiting: { ...s.byId['waiting']!, status: 'awaiting_permission', permissionCount: 1 },
      },
    }))

    function ClassicNavProbe() {
      const { nav } = useSidebarNav()
      return (
        <div data-testid="classic-nav">
          {nav?.map((item) => item.id).join(',')}
          {nav?.find((item) => item.id === 'overview')?.end}
        </div>
      )
    }

    const { container } = render(
      <TooltipProvider delay={0}>
        <OverviewBadgeSource />
        <ActivityBar />
        <ClassicNavProbe />
      </TooltipProvider>,
    )
    await settle()

    expect(container.querySelector('[data-ab-item="overview"]')).toBeTruthy()
    expect(screen.getByTestId('classic-nav').textContent).toContain('overview')
    const badge = () =>
      screen.getByTestId('classic-nav').querySelector('.kettu-overview-badge__pill')
    expect(badge()?.textContent).toBe('1')
    act(() => {
      useSessionsStore.setState({ byId: {} })
    })
    await settle()
    expect(badge()).toBeNull()

    act(() => {
      useAgentInboxStore.setState({
        byId: { 'first-msg': ITEMS[1]! },
        hosts: { 'first-msg': null },
      })
    })
    await settle()

    expect(container.querySelector('[data-ab-item="overview"]')).toBeTruthy()
    expect(screen.getByTestId('classic-nav').textContent).toContain('overview')
  })

  it('returns to Sessions automatically when the last message is removed while viewing Inbox', async () => {
    applyLanguage('en')
    const solo = ITEMS[2]!
    useAgentInboxStore.setState({
      byId: { [solo.id]: solo },
      hosts: { [solo.id]: null },
      loadedHosts: { local: true },
      supportsV2ByHost: { local: true },
      loaded: true,
    })

    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    expect(useViewStore.getState().main.kind).toBe('overview')

    act(() => {
      useAgentInboxStore.setState({ byId: {}, hosts: {} })
    })
    await settle()
    expect(useViewStore.getState().main.kind).not.toBe('overview')
  })

  it('supports partial multi-item send, Undo cancelling without sending, rollback on failure, and auto-advance to all-clear', async () => {
    applyLanguage('en')
    const multi = ITEMS[0]!
    useAgentInboxStore.setState({
      byId: { [multi.id]: multi },
      hosts: { [multi.id]: null },
      loadedHosts: { local: true },
      supportsV2ByHost: { local: true },
      loaded: true,
    })

    const answerSpy = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue(multi)

    render(
      <TooltipProvider>
        <InboxSenderList variant="activity" />
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()

    // Pick 2 of 3 items -> button changes to "Send 2 now".
    fireEvent.click(screen.getByRole('radio', { name: /Fix now/ }))
    fireEvent.click(screen.getByRole('radio', { name: /Merge into #212/ }))
    const sendBtn = screen.getByRole('button', { name: 'Send 2 now' })
    fireEvent.click(sendBtn)
    await settle()

    // Delayed 6s undo: nothing sent yet, 2 items locked read-only, 1 remains open, Undo bar visible.
    expect(answerSpy).not.toHaveBeenCalled()
    expect(document.querySelector('[data-kettu-region="inbox-undo"]')).toBeTruthy()
    expect(document.querySelectorAll('[data-locked]')).toHaveLength(2)

    // Undo restores selections and cancels without ever sending.
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await settle()
    expect(document.querySelector('[data-kettu-region="inbox-undo"]')).toBeNull()
    expect(document.querySelectorAll('[data-locked]')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Send 2 now' })).toBeTruthy()
    expect(answerSpy).not.toHaveBeenCalled()

    // Pick the 3rd item and send all 3 -> auto-advances to All-Clear; failure rolls back to Todo with picks kept!
    fireEvent.click(screen.getByRole('radio', { name: /Make it an option/ }))
    answerSpy.mockRejectedValueOnce(new Error('Host offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }))
    await settle()
    expect(document.querySelector('[data-kettu-region="inbox-clear"]')).toBeTruthy()

    await act(async () => {
      await useInboxUiStore.getState().flushPendingCommit()
    })
    await settle()

    // Commit failed -> item returns to To do with picks restored.
    expect(answerSpy).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-group="todo"]')).toBeTruthy()
    expect(Object.keys(useInboxUiStore.getState().itemPicks[multi.id] ?? {})).toHaveLength(3)
  })
})

describe('Narrow Inbox', () => {
  const reminder: SessionReminder = {
    id: 'deploy-check',
    sessionId: 'pinned',
    note: 'Check deploy logs',
    at: 4_000,
    setAt: 1_000,
    updatedAt: 4_000,
    status: 'due',
    dueAt: 4_000,
  }

  beforeEach(() => {
    applyLanguage('en')
    const matchMedia = window.matchMedia.bind(window)
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const list = matchMedia(query)
      if (query === NARROW_WINDOW) Object.defineProperty(list, 'matches', { value: true })
      return list
    })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const { pinned, finished } = useSessionsStore.getState().byId
    useSessionsStore.setState({ byId: { pinned: pinned!, finished: finished! } })
  })

  async function showInbox() {
    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
  }

  it('marks only the opened sender read and shows the next hand-off after Back', async () => {
    const markRead = vi
      .spyOn(useAgentInboxStore.getState(), 'markRead')
      .mockImplementation(async (id, unread = false) => {
        useAgentInboxStore.setState(({ byId }) => ({
          byId: { ...byId, [id]: { ...byId[id]!, unread } },
        }))
      })
    const pay = { ...ITEMS[3]!, projectPath: '/work/pay' }
    const docs = {
      ...pay,
      id: 'docs',
      sessionId: 'finished',
      projectPath: '/work/docs',
      title: 'Docs updated',
    }
    useAgentInboxStore.setState({
      byId: { [pay.id]: pay, [docs.id]: docs },
      hosts: { [pay.id]: null, [docs.id]: null },
    })
    await showInbox()
    const unread = (id: string) => useAgentInboxStore.getState().byId[id]?.unread
    expect(unread(pay.id)).toBe(true)
    fireEvent.click(screen.getByText(pay.title))
    await settle()
    expect(useInboxUiStore.getState().readingPaneSenderKey).toBe('local:session:pinned')
    expect(unread(pay.id)).toBe(false)
    expect(unread(docs.id)).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await settle()
    expect(useInboxUiStore.getState().readingPaneSenderKey).toBeNull()
    const next: AgentInboxItem = {
      ...pay,
      id: 'pay-review',
      kind: 'hand_off',
      renderKind: 'question',
      title: 'Approve the refund?',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    act(() => {
      useAgentInboxStore.setState((s) => ({
        byId: { ...s.byId, [next.id]: next },
        hosts: { ...s.hosts, [next.id]: null },
      }))
      notifyInboxMessageArrived(next, null)
    })
    await settle()
    expect(useInboxUiStore.getState().inboxToast?.itemId).toBe(next.id)
    expect(markRead).toHaveBeenCalledExactlyOnceWith(pay.id, false)
    expect(unread(next.id)).toBe(true)
    expect(unread(docs.id)).toBe(true)
    expect(document.querySelector('[data-kettu-region="inbox-list"]')).toBeTruthy()
  })

  it('clears a vanished reminder selection even with another sender in Later', async () => {
    const later = { ...ITEMS[2]!, laterAt: Date.now() + 60_000, unread: false }
    useAgentInboxStore.setState({ byId: { [later.id]: later }, hosts: { [later.id]: null } })
    useRemindersStore.setState({
      byId: { [reminder.id]: reminder },
      openBySession: { pinned: reminder },
    })
    await showInbox()
    const laterRow = () => document.querySelector('[data-group="later"] [data-inbox-sender]')
    expect(laterRow()?.textContent).toContain(later.title)
    fireEvent.click(screen.getByText(reminder.note!))
    await settle()
    expect(useInboxUiStore.getState().narrowOpened).toBe(true)
    act(() => useRemindersStore.setState({ byId: {}, openBySession: {} }))
    await settle()
    expect(useInboxUiStore.getState().narrowOpened).toBe(false)
    expect(useInboxUiStore.getState().selectedSenderKey).toBeNull()

    const news = ITEMS[3]!
    act(() => {
      useAgentInboxStore.setState({
        byId: { [later.id]: later, [news.id]: news },
        hosts: { [later.id]: null, [news.id]: null },
      })
    })
    await settle()
    expect(useAgentInboxStore.getState().byId[news.id]?.unread).toBe(true)
    expect(laterRow()?.textContent).toContain(later.title)
    expect(document.querySelector('[data-kettu-region="inbox-message"]')).toBeNull()
  })

  it('keeps Undo available after completing the last reminder and reopens it on Undo', async () => {
    useRemindersStore.setState({
      byId: { [reminder.id]: reminder },
      openBySession: { pinned: reminder },
    })
    await showInbox()
    fireEvent.click(screen.getByText(reminder.note!))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await settle()
    expect(document.querySelector('[data-kettu-region="inbox-empty"]')).toBeTruthy()
    expect(useInboxUiStore.getState().narrowOpened).toBe(false)
    expect(useViewStore.getState().main.kind).toBe('overview')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await settle()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(reminder.note)
    expect(useInboxUiStore.getState().undoBanner).toBeNull()
  })
})

describe('Sidebar request bar', () => {
  const api = window.kettu
  const bar = () => document.querySelector<HTMLButtonElement>('.k-ib-bar')
  const card = () => document.querySelector<HTMLElement>('[data-kettu-region="request-card"]')!

  afterEach(() => {
    Object.defineProperty(window, 'kettu', { configurable: true, value: api })
  })

  function installRequests(load: (sessionId: string) => ToolEntry[]) {
    applyLanguage('en')
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    learnLocalSessions(['waiting', 'running'])
    const answer = vi.fn()
    const request = async (method: string, params: { sessionId: string }) => {
      if (method === 'sessions.requests') {
        const entries = load(params.sessionId)
        const askedAt = { ask: params.sessionId === 'waiting' ? 20 : 10 }
        return { entries, askedAt, suggestions: [] }
      }
      if (method === 'permissions.respond') return answer(params)
      return api.agents.request(method as never, params as never)
    }
    const agents = Object.create(api.agents, { request: { value: request } })
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: Object.create(api, { agents: { value: agents } }),
    })
    return answer
  }

  async function showRequests(load: (sessionId: string) => ToolEntry[]) {
    useViewStore.setState({ main: { kind: 'session', sessionId: 'pinned' } })
    const answer = installRequests(load)
    render(
      <TooltipProvider>
        <RequestBar />
      </TooltipProvider>,
    )
    await settle()
    return answer
  }

  function question(id: string): ToolEntry {
    return {
      id: 'ask',
      kind: 'tool',
      toolKind: 'other',
      title: 'Choose a strategy',
      status: 'pending',
      content: [],
      locations: [],
      permissionResult: null,
      permission: {
        requestId: `req-${id}`,
        options: [],
        questions: [
          {
            header: 'Retry',
            question: `Retry strategy for ${id}?`,
            options: [{ label: 'Retry 3 times' }, { label: 'Retry 5 times' }],
            multiSelect: false,
            allowsText: true,
            secret: false,
          },
        ],
      },
    }
  }

  it('shares one retry schedule across Inbox and the sidebar and stops after an answer', async () => {
    const load = vi.fn(() => {
      throw new Error('Host busy')
    })
    installRequests(load)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    try {
      const { result } = renderHook(() => ({
        inbox: useInboxRequests('en'),
        sidebar: useInboxRequests('en'),
      }))
      await advance(0)
      for (const rows of [result.current.inbox, result.current.sidebar]) {
        expect(rows[0]).toMatchObject({ source: 'loading', error: 'Host busy' })
      }
      expect(load).toHaveBeenCalledTimes(1)
      await advance(1_999)
      expect(load).toHaveBeenCalledTimes(1)
      await advance(1)
      expect(load).toHaveBeenCalledTimes(2)
      await advance(5_000)
      expect(load).toHaveBeenCalledTimes(3)
      act(() => useSessionsStore.setState({ byId: {} }))
      await advance(10_000)
      expect(load).toHaveBeenCalledTimes(3)
      expect(result.current.inbox).toEqual([])
      expect(result.current.sidebar).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the request error and retries only that session from Inbox', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    const load = vi
      .fn((id: string) => [question(id)])
      .mockImplementationOnce(() => {
        throw new Error('Host busy')
      })
    installRequests(load)
    useOverviewUiStore.getState().setTab('inbox')
    const { container } = render(
      <TooltipProvider>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()
    const detail = () => container.querySelector('[data-kettu-region="inbox-waiting-request"]')
    expect(
      detail()?.querySelector('[data-kettu-region="inbox-request-error"]')?.textContent,
    ).toContain('Host busy')
    expect(detail()?.querySelector('[aria-busy="true"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await settle()
    expect(load.mock.calls).toEqual([['waiting'], ['waiting']])
    expect(detail()?.querySelector('[data-kettu-region="inbox-request-error"]')).toBeNull()
    expect(detail()?.textContent).toContain('Retry strategy for waiting?')
  })

  it('keeps the retried session selected when its request sorts below another session', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    const waiting = useSessionsStore.getState().byId.waiting
    if (!waiting) throw new Error('Missing waiting session')
    useSessionsStore.setState((s) => ({
      byId: { ...s.byId, running: { ...waiting, id: 'running', title: 'Another session' } },
    }))
    let failed = false
    const load = vi.fn((id: string) => {
      if (id === 'running' && !failed) {
        failed = true
        throw new Error('Second host busy')
      }
      return [question(id)]
    })
    installRequests(load)
    useOverviewUiStore.getState().setTab('inbox')
    const { container } = render(
      <TooltipProvider>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()
    const row = container.querySelector('[data-inbox-item="session:running"]')
    if (!row) throw new Error('Missing failed request')
    fireEvent.click(row)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await settle()
    expect(load.mock.calls.map(([id]) => id).sort()).toEqual(['running', 'running', 'waiting'])
    expect(
      container.querySelector('[data-kettu-region="inbox-waiting-request"]')?.textContent,
    ).toContain('Retry strategy for running?')
  })

  it('keeps a failed request visible and loads its question on Retry', async () => {
    const load = vi
      .fn((id: string) => [question(id)])
      .mockImplementationOnce(() => {
        throw new Error('Host busy')
      })
    await showRequests(load)
    fireEvent.click(bar()!)
    await settle()
    expect(card().querySelector('[data-kettu-region="inbox-request-error"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await settle()
    expect(load.mock.calls).toEqual([['waiting'], ['waiting']])
    expect(card().querySelector('[data-kettu-region="inbox-request-error"]')).toBeNull()
    expect(card().textContent).toContain('Retry strategy for waiting?')
  })

  it('ignores a held number across sessions and keeps the last receipt with no requests', async () => {
    const waiting = useSessionsStore.getState().byId.waiting!
    useSessionsStore.setState((s) => ({
      byId: {
        ...s.byId,
        running: { ...waiting, id: 'running', title: 'Second session' },
      },
    }))
    const report = ITEMS[3]!
    useAgentInboxStore.setState({ byId: { [report.id]: report }, hosts: { [report.id]: null } })
    const answer = await showRequests((id) => [question(id)])
    expect(bar()?.textContent).toContain('2 need you')
    expect(bar()?.textContent).toContain(waiting.title)
    expect(bar()?.textContent).toContain('Second session')
    fireEvent.click(bar()!)
    await settle()
    expect(card().textContent).toContain('Retry strategy for waiting?')
    fireEvent.keyDown(card(), { key: '1' })
    await settle()
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith({
      sessionId: 'waiting',
      requestId: 'req-waiting',
      answers: [{ question: 0, choices: [0] }],
    })
    expect(bar()?.textContent).toContain('1 needs you')
    expect(card().textContent).toContain('Retry strategy for running?')

    // Test the repeat guard after the separate transition pause has expired.
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + ANSWER_PAUSE_MS + 1)
    fireEvent.keyDown(card(), { key: '1', repeat: true })
    expect(answer).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(card(), { key: '1', repeat: false })
    await settle()
    expect(answer).toHaveBeenCalledTimes(2)
    expect(answer).toHaveBeenLastCalledWith({
      sessionId: 'running',
      requestId: 'req-running',
      answers: [{ question: 0, choices: [0] }],
    })
    expect(bar()).toBeNull()
    const pause = screen.getByRole('button', { name: 'Ask to pause' })
    expect(pause.title).toContain('does not revoke')
    act(() => useSessionsStore.setState({ byId: {} }))
    await settle()
    expect(useAgentInboxStore.getState().byId[report.id]?.unread).toBe(true)
    expect(bar()).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask to pause' })).toBe(pause)
    expect(useInboxUiStore.getState().requestCardHasUndo).toBe(true)
  })
})

describe('Inbox senders projection', () => {
  const makeItem = (overrides: Partial<AgentInboxItem> = {}): AgentInboxItem => ({
    id: overrides.id ?? 'ibx-1',
    sessionId: overrides.sessionId ?? 'sess-1',
    kind: overrides.kind ?? 'report',
    renderKind: overrides.renderKind ?? 'report',
    title: overrides.title ?? 'Ready for review',
    taskTitle: overrides.taskTitle ?? 'Refactor cache',
    createdAt: overrides.createdAt ?? 1_000,
    updatedAt: overrides.updatedAt ?? 1_000,
    unread: overrides.unread ?? true,
    status: overrides.status ?? 'open',
    ...overrides,
  })

  it('groups messages by sender, keeps latest first, and preserves earlier items', () => {
    const older = makeItem({
      id: 'ibx-old',
      sessionId: 'sess-1',
      title: 'Initial draft ready',
      createdAt: 1_000,
      updatedAt: 1_000,
      unread: false,
    })
    const newer = makeItem({
      id: 'ibx-new',
      sessionId: 'sess-1',
      title: 'Tests green after fix',
      createdAt: 2_000,
      updatedAt: 2_000,
      unread: true,
    })
    const other = makeItem({
      id: 'ibx-other',
      sessionId: 'sess-2',
      taskTitle: 'Docs sync',
      title: 'Updated API guide',
      createdAt: 1_500,
      updatedAt: 1_500,
      unread: false,
    })

    const { senders, badge } = buildInboxSenders({
      byId: { [older.id]: older, [newer.id]: newer, [other.id]: other },
      hosts: { [older.id]: null, [newer.id]: null, [other.id]: null },
      sessionsById: {},
      botsById: {},
      botRequestsById: {},
      routinesById: {},
      tasksById: {},
      remindersById: {},
      now: 5_000,
    })

    expect(senders).toHaveLength(2)
    expect(senders[0]!.latest?.id).toBe('ibx-new')
    expect(senders[0]!.earlier.map((e) => e.id)).toEqual(['ibx-old'])
    expect(senders[0]!.isUnread).toBe(true)
    expect(senders[1]!.latest?.id).toBe('ibx-other')
    expect(senders[1]!.isUnread).toBe(false)
    expect(badge).toEqual({ handOffs: 0, unread: 1 })
  })

  it('groups a remote worktree delivery with the dispatching local Bot', () => {
    const bot = useBotsStore.getState().byId['release-bot']!
    const report = makeItem({ botId: bot.id, sessionId: bot.mainSessionId! })
    const { senders } = buildInboxSenders({
      byId: { [report.id]: report },
      hosts: { [report.id]: null },
      sessionsById: {},
      botsById: { [bot.id]: bot },
      botRequestsById: {
        remote: {
          id: 'remote',
          botId: bot.id,
          targetHostId: 'studio',
          targetHostName: 'Studio',
          targetPlatform: 'darwin',
          title: 'Review remote work',
          prompt: 'Update the app',
          source: { kind: 'main' },
          projectName: 'app',
          projectPath: '/work/app',
          agentId: bot.agentId,
          model: null,
          scope: bot.scope,
          worktree: true,
          branch: 'feat/remote',
          sessionId: 'remote-work',
          status: 'delivered',
          summary: null,
          error: null,
          dedupKey: null,
          createdAt: 1_000,
          updatedAt: 2_000,
          startedAt: 1_000,
          endedAt: 2_000,
          archivedAt: null,
          delivery: {
            summary: 'Ready to merge',
            steps: [],
            checks: [],
            checksMs: null,
            rule: null,
            base: 'dev',
            files: 1,
            added: 1,
            removed: 0,
            reportedAt: 2_000,
          },
        },
      },
      routinesById: {},
      tasksById: {},
      remindersById: {},
      now: 5_000,
    })
    expect(senders).toHaveLength(1)
    expect(senders[0]!.hostId).toBeNull()
    expect(senders[0]!.key).toBe('local:bot:release-bot')
    expect(senders[0]!.pendingDeliveries.map((entry) => entry.id)).toEqual(['remote'])
  })

  it('separates todos from unread news and suppresses badges for muted senders', () => {
    const handOff = makeItem({
      id: 'ibx-ho',
      sessionId: 'sess-ho',
      kind: 'hand_off',
      renderKind: 'question',
      title: 'Choose rollout window',
      unread: true,
      createdAt: 3_000,
      updatedAt: 3_000,
    })
    const mutedFailure = makeItem({
      id: 'ibx-muted',
      sessionId: 'sess-muted',
      kind: 'failed',
      renderKind: 'report',
      title: 'Nightly lint failed',
      routineId: 'routine-1',
      sender: { kind: 'routine', id: 'routine-1' },
      unread: true,
      createdAt: 2_000,
      updatedAt: 2_000,
    })

    const { senders, badge } = buildInboxSenders({
      byId: { [handOff.id]: handOff, [mutedFailure.id]: mutedFailure },
      hosts: { [handOff.id]: null, [mutedFailure.id]: null },
      mutedByHost: { local: [{ kind: 'routine', id: 'routine-1' }] },
      supportsV2ByHost: { local: true },
      sessionsById: {},
      botsById: {},
      botRequestsById: {},
      routinesById: {},
      tasksById: {},
      remindersById: {},
      now: 5_000,
    })

    expect(senders[0]!.hasHandOff).toBe(true)
    expect(senders[1]!.isMuted).toBe(true)
    expect(senders[1]!.isUnread).toBe(false)
    expect(senders[1]!.supportsSenderControls).toBe(true)
    expect(badge).toEqual({ handOffs: 1, unread: 0 })
  })

  it('surfaces due session reminders as todos and resolves explicit sender identity', () => {
    const reminder: SessionReminder = {
      id: 'rem-1',
      sessionId: 'sess-rem',
      at: 4_000,
      note: 'Check deploy logs',
      setAt: 1_000,
      updatedAt: 4_000,
      status: 'due',
      dueAt: 4_000,
    }

    const { senders, badge } = buildInboxSenders({
      byId: {},
      hosts: {},
      sessionsById: {},
      botsById: {},
      botRequestsById: {},
      routinesById: {},
      tasksById: {},
      remindersById: { [reminder.id]: reminder },
      now: 5_000,
    })

    expect(senders).toHaveLength(1)
    expect(senders[0]!.hasHandOff).toBe(true)
    expect(senders[0]!.headline).toBe('Check deploy logs')
    expect(badge).toEqual({ handOffs: 1, unread: 0 })
    expect(
      resolveItemSender(
        makeItem({
          sender: { kind: 'bot', id: 'bot-1' },
          sessionId: 'host-a:sess-9',
        }),
      ),
    ).toEqual({ kind: 'bot', id: 'bot-1' })
  })
})

describe('Inbox message identity', () => {
  it('opens the exact message of a notification instead of its newer sibling', async () => {
    applyLanguage('en')
    const old = { ...ITEMS[3]!, unread: false }
    const next = { ...old, id: 'new', title: 'A later report', createdAt: old.createdAt + 1 }
    useAgentInboxStore.setState({
      byId: { [old.id]: old, [next.id]: next },
      hosts: { [old.id]: null, [next.id]: null },
    })
    useOverviewUiStore.getState().setInboxProjectFilter('other')
    expect(openInboxItem(old.id, 'studio', old.sessionId)).toBe(false)
    expect(openInboxItem(old.id, null, 'unrelated')).toBe(false)
    expect(openInboxItem(old.id, null, old.sessionId)).toBe(true)
    expect(useOverviewUiStore.getState().inboxProjectFilter).toBeNull()
    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    expect(useInboxUiStore.getState().visibleMessage?.itemId).toBe(old.id)
    act(() => useInboxUiStore.getState().selectSender('local:session:pinned'))
    await settle()
    expect(useInboxUiStore.getState().pendingMessage).toBeNull()
    expect(useInboxUiStore.getState().visibleMessage?.itemId).toBe(next.id)
  })

  it('formats the live tool title after a reply before falling back to activity details', async () => {
    applyLanguage('en')
    const item = {
      ...ITEMS[0]!,
      kind: 'report' as const,
      routineId: undefined,
      sender: undefined,
      items: undefined,
      unread: false,
    }
    useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
    useSessionsStore.setState((s) => ({
      byId: {
        ...s.byId,
        running: {
          ...s.byId.running!,
          activity: {
            entryId: 'call',
            toolKind: 'other',
            title: 'mcp__kettu__read_kettu_guide',
            detail: 'fallback',
            startedAt: item.createdAt,
          },
        },
      },
    }))
    useInboxUiStore.getState().recordReply('local:session:running', item.id, 'Continue')
    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    expect(document.querySelector('.k-ib-mine__status')?.textContent).toContain(
      'Yuyu Code: read_guide',
    )
  })

  it.each(['changed', 'answered', 'moved', 'offline'])(
    'checks the original question again when the undo period ends (%s)',
    async (change) => {
      applyLanguage('en')
      const item = ITEMS[0]!
      const host = change === 'offline' ? 'studio' : null
      useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: host } })
      const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue(item)
      render(
        <TooltipProvider>
          <InboxPage />
        </TooltipProvider>,
      )
      await settle()
      fireEvent.click(screen.getByRole('radio', { name: /Fix now/ }))
      const button = screen.getByRole('button', { name: 'Send 1 now' })
      act(() => {
        button.click()
        button.click()
      })
      expect(useInboxUiStore.getState().optimisticCommits).toHaveLength(1)
      await act(async () => {
        useInboxUiStore.getState().setDraft(item.id, 'New draft')
        if (change === 'offline') {
          useHostsStore.setState({ status: null, kept: [] })
        } else if (change === 'moved') {
          useAgentInboxStore.setState({ hosts: { [item.id]: 'studio' } })
        } else {
          const updated: AgentInboxItem =
            change === 'answered'
              ? { ...item, status: 'done' }
              : {
                  ...item,
                  items: item.items!.map((sub) => ({ ...sub, title: 'A different task' })),
                }
          useAgentInboxStore.setState({ byId: { [item.id]: updated } })
        }
        await inboxUndoQueue.flushNow()
      })
      expect(answer).not.toHaveBeenCalled()
      expect(useInboxUiStore.getState().drafts[item.id]).toBe('New draft')
      expect(useInboxUiStore.getState().optimisticCommits).toHaveLength(0)
    },
  )

  it('refuses a changed hand-off before queuing an answer', async () => {
    applyLanguage('en')
    const item = ITEMS[0]!
    useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
    render(
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(screen.getByRole('radio', { name: /Fix now/ }))
    const button = screen.getByRole('button', { name: 'Send 1 now' })
    act(() => {
      useAgentInboxStore.setState({
        byId: { [item.id]: { ...item, context: 'Different instructions' } },
      })
      button.click()
    })
    expect(inboxUndoQueue.hasPendingWork).toBe(false)
    expect(screen.getByRole('radio', { name: /Fix now/ }).getAttribute('aria-checked')).toBe(
      'false',
    )
  })
})
