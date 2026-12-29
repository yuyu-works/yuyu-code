// Regression tests for #13471: `post_inbox` with `kind: "hand_off"`, `renderKind: "decision"`,
// and `options` (without `items` or `preview`) must render clickable option buttons with titles,
// summaries, pros/cons, and recommended badge, and wire selection back to `agentInbox.answer`.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as sharedAgentInbox from '@shared/agent-inbox'
import type { AgentInboxItem } from '@shared/agent-inbox'
import type { RoutineRun } from '@shared/routines'
import type { ToolEntry } from '@shared/thread'
import * as notifications from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import InboxPage from '@renderer/features/inbox/inbox-page'
import { InboxSenderList } from '@renderer/features/inbox/inbox-sidebar-list'
import {
  inboxUndoQueue,
  openInboxItem,
  useInboxUiStore,
} from '@renderer/features/inbox/inbox-store'
import { RequestBar } from '@renderer/features/inbox/request-bar'
import { buildRoutineFailureRunSpecs } from '@renderer/features/inbox/routine-runs-model'
import { formatInboxDetailTime, formatInboxTime } from '@renderer/features/inbox/time-format'
import {
  observeInboxSessionSummary,
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewBadge, useOverviewUiStore } from '@renderer/features/overview/use-overview'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useBotsStore } from '@renderer/stores/bots'
import { useRemindersStore } from '@renderer/stores/reminders'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

function makeDecisionHandOff(overrides: Partial<AgentInboxItem> = {}): AgentInboxItem {
  return {
    id: overrides.id ?? 'ibx-dec-1',
    sessionId: overrides.sessionId ?? 'running',
    sender: overrides.sender ?? { kind: 'session', id: 'running' },
    agentId: 'codex',
    kind: 'hand_off',
    renderKind: 'decision',
    title: 'Choose release strategy',
    context: 'Both approaches pass CI.\n\nPick the rollout plan you prefer.',
    taskTitle: 'Release decision',
    createdAt: 1_770_000_500_000,
    updatedAt: 1_770_000_500_000,
    unread: true,
    status: 'open',
    link: {
      label: 'Issue #1',
      subtitle: 'Feature request',
      url: 'https://example.com/issue/1',
    },
    facts: [{ label: 'Type', value: 'Enhancement' }],
    options: [
      {
        id: 'opt_a',
        title: 'Plan A',
        summary: 'Ship incrementally behind a flag',
        pros: ['Low rollout risk'],
        cons: ['Requires flag cleanup later'],
        recommended: true,
      },
      {
        id: 'opt_b',
        title: 'Plan B',
        summary: 'Enable directly for all users',
        pros: ['No feature flag overhead'],
        cons: ['Wider blast radius'],
      },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  seedStores()
  inboxUndoQueue.clearForTest()
  useInboxUiStore.setState({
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
    requestCardHasUndo: false,
    activeRequestKey: null,
    enlargedDecision: null,
    inboxToast: null,
  })
  useAgentInboxStore.setState({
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
  vi.restoreAllMocks()
  cleanup()
  resetInboxRequestsStore()
  useOverviewUiStore.setState(useOverviewUiStore.getInitialState())
  useAgentInboxStore.setState({ byId: {}, hosts: {}, loadedHosts: {}, loaded: false })
})

it('renders empty quiet state cleanly in English and Simplified Chinese', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
  useSessionsStore.setState({ byId: {} })
  useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
  useBotsStore.setState({ requestsById: {} })
  useRoutinesStore.setState({ byId: {}, order: [] })
  useOverviewUiStore.getState().setTab('review', true)
  for (const locale of ['en', 'zh-CN'] as const) {
    await applyLanguage(locale)
    const { container, unmount } = render(
      <TooltipProvider>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()
    expect(container.querySelector('.k-ov-queue-empty')?.textContent).toBe(
      locale === 'en' ? 'Nothing waiting for review' : '现在没有待评审的条目',
    )
    expect(container.querySelector('.k-ov-empty-center__title')?.textContent).toBe(
      locale === 'en' ? 'All caught up' : '待评审已清空',
    )
    unmount()
  }
})

describe('Overview hand_off decision options (#13471)', () => {
  it.each(['en', 'zh-CN'] as const)(
    'opens the requested message on its computer and sends only the selected option and note (%s)',
    async (locale) => {
      await applyLanguage(locale)
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
      useSessionsStore.setState({ byId: {} })
      const item = makeDecisionHandOff({
        sessionId: 'kettu-host:studio:running',
        unread: false,
      })
      const other = makeDecisionHandOff({ id: 'other', title: 'Other decision' })
      useAgentInboxStore.setState({
        byId: { [item.id]: item, [other.id]: other },
        hosts: { [item.id]: 'studio', [other.id]: null },
      })
      const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue({
        ...item,
        status: 'done',
        done: { answer: { option: 'opt_b', text: 'Go ahead' }, at: Date.now(), label: 'Plan B' },
      })
      expect(openInboxItem(item.id, null, 'running')).toBe(false)
      expect(openInboxItem(item.id, 'studio', 'different')).toBe(false)
      expect(openInboxItem('missing', 'studio', 'running')).toBe(false)
      expect(openInboxItem(item.id, 'studio', 'running')).toBe(true)
      expect(useOverviewUiStore.getState()).toMatchObject({
        tab: 'review',
        hostFilter: 'studio',
        pickedOpen: `msg:${item.id}`,
      })
      const { container } = render(
        <TooltipProvider>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()

      expect(container.querySelector('.k-ov-detail-title')?.textContent).toBe(item.title)
      expect(container.textContent).not.toContain(other.title)
      const first = container.querySelector<HTMLButtonElement>('[data-option="opt_a"]')!
      const second = container.querySelector<HTMLButtonElement>('[data-option="opt_b"]')!
      expect(first.querySelector('.k-ov-pill')).toBeTruthy()
      expect(second.querySelector('.k-ov-pill')).toBeNull()
      expect(first.textContent).toContain('Ship incrementally behind a flag')
      expect(first.textContent).toContain('Low rollout risk')
      expect(first.textContent).toContain('Requires flag cleanup later')
      expect(first.getAttribute('aria-checked')).toBe('true')
      fireEvent.click(second)
      expect(first.getAttribute('aria-checked')).toBe('false')
      expect(second.getAttribute('aria-checked')).toBe('true')
      fireEvent.change(container.querySelector('.k-ov-note-input')!, {
        target: { value: 'Go ahead' },
      })
      expect(answer).not.toHaveBeenCalled()
      fireEvent.click(container.querySelector('[data-ov-primary]')!)
      await settle()
      expect(answer).toHaveBeenCalledExactlyOnceWith(item.id, { option: 'opt_b', text: 'Go ahead' })
    },
  )

  it('shows the chosen option in resolved history without a second reply action', async () => {
    await applyLanguage('en')
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
    useSessionsStore.setState({ byId: {} })
    const item = makeDecisionHandOff({
      status: 'done',
      unread: false,
      done: { answer: { option: 'opt_b' }, at: Date.now(), label: 'Plan B' },
    })
    useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
    expect(openInboxItem(item.id, null, item.sessionId)).toBe(false)
    useOverviewUiStore.getState().setTab('done')
    const { container } = render(
      <TooltipProvider>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()
    expect(container.textContent).toContain(item.title)
    expect(container.textContent).toContain('Plan B')
    expect(container.querySelector('[data-option]')).toBeNull()
    expect(container.querySelector('.k-ov-note-input')).toBeNull()
    expect(container.querySelector('[data-ov-primary]')).toBeNull()
  })
})

describe('Inbox hand_off decision options (#13471)', () => {
  it.each(['en', 'zh-CN'] as const)(
    'renders clickable option buttons with recommended badge, summary, pros, and cons (%s)',
    async (locale) => {
      applyLanguage(locale)
      const item = makeDecisionHandOff()
      useAgentInboxStore.setState({
        byId: { [item.id]: item },
        hosts: { [item.id]: null },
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

      const region = document.querySelector('[data-kettu-region="inbox-options"]')
      expect(region).toBeTruthy()

      const optAButton = document.querySelector<HTMLButtonElement>('[data-option-id="opt_a"]')
      const optBButton = document.querySelector<HTMLButtonElement>('[data-option-id="opt_b"]')
      expect(optAButton).toBeTruthy()
      expect(optBButton).toBeTruthy()
      expect(optAButton?.hasAttribute('data-recommended')).toBe(true)
      expect(optBButton?.hasAttribute('data-recommended')).toBe(false)
      expect(optAButton?.textContent).toContain('Plan A')
      expect(optAButton?.textContent).toContain('Ship incrementally behind a flag')
      expect(optAButton?.textContent).toContain('Low rollout risk')
      expect(optAButton?.textContent).toContain('Requires flag cleanup later')
      expect(optBButton?.textContent).toContain('Plan B')
      expect(optBButton?.textContent).toContain('Enable directly for all users')
      expect(optBButton?.textContent).toContain('No feature flag overhead')
      expect(optBButton?.textContent).toContain('Wider blast radius')
    },
  )

  it('sends the selected option (and optional note) back to the originating session via Undo commit', async () => {
    applyLanguage('en')
    const item = makeDecisionHandOff({ unread: false })
    useAgentInboxStore.setState({
      byId: { [item.id]: item },
      hosts: { [item.id]: null },
      loadedHosts: { local: true },
      supportsV2ByHost: { local: true },
      loaded: true,
    })

    const kettuTarget = window.kettu as unknown as Record<string, unknown>
    const hadAgents = Object.prototype.hasOwnProperty.call(kettuTarget, 'agents')
    const prevAgents = kettuTarget['agents']
    kettuTarget['agents'] = {
      request: vi.fn(async () => null),
    }

    try {
      const answerSpy = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue({
        ...item,
        status: 'done',
        done: { answer: { option: 'opt_a', text: 'Go ahead' }, at: Date.now(), label: 'Plan A' },
      })

      render(
        <TooltipProvider>
          <InboxSenderList variant="activity" />
          <InboxPage />
        </TooltipProvider>,
      )
      await settle()

      // Attach an optional note before clicking Plan A.
      const replyInput = screen.getByPlaceholderText('Reply')
      fireEvent.change(replyInput, { target: { value: 'Go ahead' } })

      const optAButton = document.querySelector<HTMLButtonElement>('[data-option-id="opt_a"]')!
      fireEvent.click(optAButton)
      await settle()

      // Delayed 6s Undo banner appears before commit fires; undo restores open state cleanly.
      expect(answerSpy).not.toHaveBeenCalled()
      expect(document.querySelector('[data-kettu-region="inbox-undo"]')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
      await settle()
      expect(document.querySelector('[data-kettu-region="inbox-undo"]')).toBeNull()
      expect(answerSpy).not.toHaveBeenCalled()

      // Click Plan A again and flush commit.
      const optAButtonAgain = document.querySelector<HTMLButtonElement>('[data-option-id="opt_a"]')
      expect(optAButtonAgain).toBeTruthy()
      fireEvent.click(optAButtonAgain!)
      await settle()

      await act(async () => {
        await useInboxUiStore.getState().flushPendingCommit()
      })
      await settle()

      expect(answerSpy).toHaveBeenCalledTimes(1)
      expect(answerSpy).toHaveBeenCalledWith(
        item.id,
        { option: 'opt_a', text: 'Go ahead' },
        'Plan A',
      )
      expect(
        sharedAgentInbox.shouldNotifySessionOnInboxAnswer(item, {
          option: 'opt_a',
          text: 'Go ahead',
        }),
      ).toBe(true)
      expect(
        sharedAgentInbox.formatAgentInboxFollowUpPrompt(item, {
          option: 'opt_a',
          text: 'Go ahead',
        }),
      ).toContain('"opt_a" (Plan A)')
    } finally {
      if (hadAgents) kettuTarget['agents'] = prevAgents
      else delete kettuTarget['agents']
    }
  })

  it('shows answered decision options as read-only with the chosen option marked', async () => {
    applyLanguage('en')
    const answered = makeDecisionHandOff({
      status: 'done',
      unread: false,
      done: { answer: { option: 'opt_b' }, at: 1_770_000_600_000, label: 'Plan B' },
    })
    useAgentInboxStore.setState({
      byId: { [answered.id]: answered },
      hosts: { [answered.id]: null },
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

    const optAButton = document.querySelector<HTMLButtonElement>('[data-option-id="opt_a"]')!
    const optBButton = document.querySelector<HTMLButtonElement>('[data-option-id="opt_b"]')!
    expect(optAButton.disabled).toBe(true)
    expect(optBButton.disabled).toBe(true)
    expect(optAButton.hasAttribute('data-chosen')).toBe(false)
    expect(optBButton.hasAttribute('data-chosen')).toBe(true)
  })
})

describe('Inbox times and routine failures', () => {
  const now = new Date(2026, 11, 29, 10).getTime()
  const early = new Date(2026, 11, 29, 3).getTime()
  const yesterday = new Date(2026, 11, 28, 22, 15).getTime()

  it.each([
    ['zh-CN', now - 120_000, '2 分钟', '2 分钟前'],
    ['en', now - 120_000, '2 min', '2 min ago'],
    ['zh-CN', early, '03:00', '今天 03:00'],
    ['en', early, '03:00', 'Today 03:00'],
    ['zh-CN', yesterday, '昨天', '昨天 22:15'],
    ['en', yesterday, 'Yesterday', 'Yesterday 22:15'],
    // Live events can be slightly newer than the most recent clock tick.
    ['zh-CN', now + 5_000, '1 分钟', '1 分钟前'],
    ['en', now + 5_000, '1 min', '1 min ago'],
  ] as const)('formats the row and detail timestamps for %s at %i', (locale, at, row, detail) => {
    expect(formatInboxTime(at, locale, now)).toBe(row)
    expect(formatInboxDetailTime(at, locale, now)).toBe(detail)
  })

  it('localizes failed and skipped runs without inventing a successful run', async () => {
    await applyLanguage('zh-CN')
    const t = i18n.getFixedT('zh-CN', 'overview')
    const failed: RoutineRun = {
      id: 'run-fail',
      routineId: 'rt-1',
      trigger: 'schedule',
      scheduledFor: early,
      count: 1,
      status: 'failed',
      reason: null,
      sessionId: 'sess-run-1',
      startedAt: early,
      endedAt: early + 4_000,
      workingMs: 4_000,
      stopReason: null,
      error: { message: 'Disk full' },
      output: null,
      usage: null,
      changedFiles: [],
      seen: false,
    }
    expect(buildRoutineFailureRunSpecs(null, [failed], 'zh-CN', now, t)).toEqual([
      {
        id: failed.id,
        sessionId: failed.sessionId,
        label: '昨晚那次',
        detail: '03:00，跑了 4 秒',
        tone: 'bad',
      },
    ])

    const skipped: RoutineRun = {
      ...failed,
      id: 'run-skip',
      status: 'skipped',
      reason: 'overlap',
      endedAt: early,
      workingMs: 0,
      sessionId: null,
      error: null,
    }
    expect(buildRoutineFailureRunSpecs(null, [skipped], 'zh-CN', now, t)).toMatchObject([
      { id: skipped.id, label: '已跳过：上次运行还在工作。', detail: '03:00', sessionId: null },
    ])
  })
})

describe('Inbox request bar answers', () => {
  const api = window.kettu

  afterEach(() => {
    Object.defineProperty(window, 'kettu', { value: api, configurable: true })
  })

  function permission(id: string): ToolEntry {
    return {
      id,
      kind: 'tool',
      toolKind: 'execute',
      title: 'Run command',
      rawInput: `echo ${id}`,
      status: 'pending',
      content: [],
      locations: [],
      permissionResult: null,
      permission: {
        requestId: `req-${id}`,
        risk: 'risky',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
  }

  function Badge() {
    return <output>{useOverviewBadge().waiting}</output>
  }

  // A permission card can live in a protected shadow root.
  const roots = () => [document.body, ...getProtectedOverlayRoots()]
  const commands = () =>
    roots().flatMap((root) =>
      [...root.querySelectorAll('.k-ib-ask__code')].map((code) => code.textContent),
    )
  const allow = () =>
    roots()
      .flatMap((root) => [...root.querySelectorAll('button')])
      .find((button) => button.textContent === 'Allow once')

  async function openRequests(
    entries: ToolEntry[],
    respond = () => Promise.resolve(),
    read = (pending: ToolEntry[]) => pending,
  ) {
    await applyLanguage('en')
    resetInboxRequestsStore()
    useTasksStore.setState({ summaries: {} })
    const base = useSessionsStore.getState().byId.waiting!
    let hostEntries = entries
    const updateSummary = (next: ToolEntry[]) => {
      hostEntries = next
      const summary = {
        ...base,
        permissionCount: next.length,
        directPermissionCount: next.length,
        ...(next.length ? {} : { status: 'running' as const, attention: 'none' as const }),
      }
      observeInboxSessionSummary(summary)
      useSessionsStore.setState({ byId: { waiting: summary } })
    }
    updateSummary(entries)
    type HostRequest = (method: string, params: unknown) => Promise<unknown>
    const request = vi.fn<HostRequest>((method) => {
      if (method === 'sessions.requests') {
        return Promise.resolve({ entries: read(hostEntries), askedAt: {}, suggestions: [] })
      }
      if (method === 'permissions.respond') return respond()
      return new Promise<never>(() => {})
    })
    Object.defineProperty(window, 'kettu', {
      value: { ...api, agents: { ...api.agents, request } },
      configurable: true,
    })
    const { container } = render(
      <TooltipProvider>
        <Badge />
        <RequestBar />
      </TooltipProvider>,
    )
    await settle()
    const bar = () => container.querySelector<HTMLButtonElement>('.k-ib-bar')
    const badge = () => container.querySelector('output')?.textContent
    expect(badge()).toBe(String(entries.length))
    fireEvent.click(bar()!)
    await settle()
    return { request, updateSummary, bar, badge }
  }

  it('keeps a failed answer available for retry and never sends a pause or undo', async () => {
    vi.spyOn(notifications, 'toast').mockImplementation(() => {})
    const reply = Promise.withResolvers<void>()
    const respond = vi.fn(() => Promise.resolve()).mockReturnValueOnce(reply.promise)
    const { request, bar, badge, updateSummary } = await openRequests([permission('one')], respond)
    fireEvent.click(allow()!)
    await settle()
    expect(allow()?.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /Ask to pause|Undo/ })).toBeNull()

    await act(async () => reply.reject(new Error('host disconnected')))
    await settle()
    expect(allow()?.disabled).toBe(false)
    expect(bar()?.textContent).toContain('1 needs you')
    expect(badge()).toBe('1')
    expect(screen.queryByRole('button', { name: /Ask to pause|Undo/ })).toBeNull()
    expect(request).toHaveBeenCalledWith('permissions.respond', {
      sessionId: 'waiting',
      requestId: 'req-one',
      optionId: 'allow-once',
    })
    const methods = request.mock.calls.map(([method]) => method)
    expect(methods).not.toContain('sessions.queue')
    expect(methods).not.toContain('sessions.send')
    expect(methods).not.toContain('decisions.undo')
    expect(respond).toHaveBeenCalledTimes(1)

    fireEvent.click(allow()!)
    await settle()
    expect(respond).toHaveBeenCalledTimes(2)
    expect(bar()).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask to pause' })).toBeTruthy()
    act(() => updateSummary([]))
    await settle()
    expect(badge()).toBe('0')
  })

  it('offers retry for the remaining request after the first answer and a failed read', async () => {
    const second = permission('b')
    let unavailable = false
    const read = (entries: ToolEntry[]) => {
      if (unavailable) throw new Error('Host busy')
      return entries
    }
    const { updateSummary, bar, badge } = await openRequests(
      [permission('a'), second],
      undefined,
      read,
    )
    const button = allow()
    if (button === undefined) throw new Error('Missing first request')
    fireEvent.click(button)
    await settle()
    expect(commands()).toEqual(['echo b'])
    unavailable = true
    act(() => updateSummary([second]))
    await settle()
    expect(badge()).toBe('1')
    expect(bar()?.textContent).toContain('1 needs you')
    unavailable = false
    const retry = roots()
      .flatMap((root) => [...root.querySelectorAll('button')])
      .find((action) => action.textContent === 'Retry')
    if (retry === undefined) throw new Error('Missing retry action')
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + ANSWER_PAUSE_MS + 1)
    fireEvent.click(retry)
    await settle()
    expect(commands()).toEqual(['echo b'])
  })

  it('keeps both answers hidden when the summary confirms only the first', async () => {
    const first = permission('a')
    const second = permission('b')
    const { request, updateSummary, bar, badge } = await openRequests([first, second])
    expect(bar()?.textContent).toContain('2 need you')
    expect(commands()).toEqual(['echo a'])
    fireEvent.click(allow()!)
    await settle()
    expect(bar()?.textContent).toContain('1 needs you')
    expect(commands()).toEqual(['echo b'])
    expect(screen.getByRole('button', { name: 'Ask to pause' })).toBeTruthy()

    // Automatic navigation guards against a second click intended for the previous request.
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + ANSWER_PAUSE_MS + 1)
    fireEvent.click(allow()!)
    await settle()
    expect(request.mock.calls.filter(([method]) => method === 'permissions.respond')).toEqual([
      ['permissions.respond', { sessionId: 'waiting', requestId: 'req-a', optionId: 'allow-once' }],
      ['permissions.respond', { sessionId: 'waiting', requestId: 'req-b', optionId: 'allow-once' }],
    ])
    expect(bar()).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask to pause' })).toBeTruthy()

    // A slow host still lists the second request after confirming only the first.
    act(() => updateSummary([second]))
    await settle()
    expect(badge()).toBe('1')
    expect(useInboxRequestsStore.getState().bySession.waiting?.entries).toEqual([second])
    expect(bar()).toBeNull()
    expect(allow()).toBeUndefined()

    act(() => updateSummary([second, permission('c')]))
    await settle()
    expect(bar()?.textContent).toContain('1 needs you')
    expect(commands()).toEqual(['echo c'])
  })
})
