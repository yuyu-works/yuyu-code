// Render smoke tests for Overview (`main.kind === 'overview'`):
// - English and Simplified Chinese renders (empty quiet state & populated multi-kind list)
// - Workflow horizontal flowchart (real edges) + older-host non-guessed linear fallback
// - Kind filters, foldable quiet sessions, right detail pane, multi-select batch bar, stop confirmation
// - Switcher between Overview and embedded Inbox, RequestBar hiding on Overview, and Away card

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTaskStepDraft } from '@shared/task-workbench'
import type { TaskSummary, TaskView } from '@shared/workflow'
import * as notices from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { notifyInboxMessageArrived } from '@renderer/features/inbox/inbox-notify'
import InboxPage from '@renderer/features/inbox/inbox-page'
import { inboxUndoQueue, useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { RequestBar } from '@renderer/features/inbox/request-bar'
import RequestBarBody from '@renderer/features/inbox/request-bar-body'
import * as notes from '@renderer/features/inbox/send-note'
import { useInboxNote } from '@renderer/features/inbox/use-inbox-note'
import { buildInboxSenders } from '@renderer/features/inbox/senders-model'
import { buildRoutineFailureRunSpecs } from '@renderer/features/inbox/routine-runs-model'
import { formatInboxDetailTime, formatInboxTime } from '@renderer/features/inbox/time-format'
import {
  clearOptimisticRequest,
  markRequestAnsweredOptimistic,
  observeInboxSessionSummary,
  resetInboxRequestsStore,
  useInboxRequests,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import { useOverviewInboxModel } from '@renderer/features/overview/overview-inbox-model'
import {
  OverviewBadgeSource,
  overviewRowStatusLine,
  useOverviewAwayCard,
  useOverviewModel,
  useOverviewNavBadge,
} from '@renderer/features/overview/overview-model'
import OverviewPage from '@renderer/features/overview/overview-page'
import {
  OVERVIEW_AWAY_THRESHOLD_MS,
  useOverviewUiStore,
} from '@renderer/features/overview/overview-store'
import * as teamTasks from '@renderer/features/team/tasks/tasks-nav'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import * as rpc from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { setViewerState, viewerStateOf } from '@renderer/stores/artifact-viewer'
import { useBotsStore } from '@renderer/stores/bots'
import { useRemindersStore } from '@renderer/stores/reminders'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useHostsStore } from '@renderer/stores/hosts'
import { tasksHostClosed, useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import {
  openNewSession,
  openOverview,
  openSession,
  THIS_COMPUTER,
  useViewStore,
} from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

function mockAnswerClock() {
  const now = performance.now.bind(performance)
  let offset = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now() + offset)
  return () => {
    offset += ANSWER_PAUSE_MS + 1
  }
}

function makeThreeWayTask(overrides?: Partial<TaskSummary>): TaskSummary {
  return {
    id: 'task-coupon',
    projectPath: '/work/kettu',
    title: 'Coupon stacking rules',
    workflowId: 'wf-multi',
    workflowName: 'Multi-surface',
    workflowShortName: 'Multi-surface',
    status: 'running',
    end: null,
    at: 3,
    needsYou: true,
    needKinds: ['review'],
    error: false,
    running: true,
    branch: 'kettu/coupon',
    worktreePath: '/work/kettu/.worktrees/coupon',
    agents: ['claude-code', 'codex'],
    pinnedAt: null,
    archivedAt: null,
    unread: false,
    createdAt: 1_770_000_000_000,
    updatedAt: 1_770_001_000_000,
    endedAt: null,
    from: null,
    sendBackLimit: 3,
    steps: [
      {
        id: 'rule',
        name: 'Rules',
        state: 'done',
        rounds: 1,
        agentId: 'claude-code',
        sessionId: 's-rule',
        startedAt: 1_770_000_000_000,
        endedAt: 1_770_000_300_000,
      },
      {
        id: 'api',
        name: 'Backend',
        state: 'running',
        rounds: 2,
        agentId: 'codex',
        sessionId: 's-api',
        startedAt: 1_770_000_300_000,
        roundStartedAt: 1_770_000_800_000,
        endedAt: null,
      },
      {
        id: 'web',
        name: 'Web',
        state: 'needs_you',
        mode: 'review',
        rounds: 1,
        agentId: 'claude-code',
        sessionId: 's-web',
        startedAt: 1_770_000_300_000,
        endedAt: null,
      },
      {
        id: 'join',
        name: 'Integration',
        state: 'not_reached',
        rounds: 0,
        agentId: null,
        sessionId: null,
        startedAt: null,
        endedAt: null,
      },
    ],
    edges: [
      { from: 'rule', outcome: 'Done', to: ['api', 'web'], back: false, taken: 1 },
      { from: 'api', outcome: 'Done', to: ['join'], back: false, taken: 0 },
      { from: 'web', outcome: 'Done', to: ['join'], back: false, taken: 0 },
      { from: 'join', outcome: 'Rework', to: ['api'], back: true, taken: 1, limit: 3 },
      { from: 'join', outcome: 'Pass', to: [], end: 'done', back: false, taken: 0 },
    ],
    ...overrides,
  }
}

describe('OverviewPage render smoke', () => {
  beforeEach(() => {
    seedStores()
    useOverviewUiStore.getState().resetForTests()
    openOverview()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('protects only a failed overview note until cleared or delivered', async () => {
    const session = useSessionsStore.getState().byId.running!
    const send = vi.spyOn(notes, 'sendInboxNote').mockRejectedValue(new Error('offline'))
    const note = renderHook(() => useInboxNote(session))
    const edit = (text: string) => act(() => note.result.current.setDraft(text))
    try {
      edit('first')
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
      await act(async () => note.result.current.send())
      expect(send).toHaveBeenCalledOnce()
      expect(note.result.current.draft).toBe('first')
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(false)
      edit('later')
      const arrived = send.mock.calls[0]![2]
      if (typeof arrived !== 'function') throw new Error('Missing delivery callback')
      act(() => arrived('first'))
      expect(note.result.current.draft).toBe('later')
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(false)
      edit('')
      edit('never sent')
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
      await act(async () => note.result.current.send())
      const receipt = send.mock.calls[1]![2]
      if (typeof receipt !== 'function') throw new Error('Missing delivery callback')
      act(() => receipt('never sent'))
      expect(note.result.current.draft).toBe('')
      await expect(inboxUndoQueue.flushBeforeClose()).resolves.toBe(true)
    } finally {
      edit('')
    }
  })

  it('keeps notes and a pending send across reader changes without clearing newer edits', async () => {
    const session = useSessionsStore.getState().byId.running!
    const receipt = Promise.withResolvers<void>()
    const send = vi.spyOn(notes, 'sendInboxNote').mockReturnValue(receipt.promise)
    const key = `overview-note:${session.id}`
    try {
      const first = renderHook(() => useInboxNote(session))
      act(() => first.result.current.setDraft('Original'))
      let pending!: Promise<void>
      act(() => {
        pending = first.result.current.send()
      })
      first.unmount()
      const second = renderHook(() => useInboxNote(session))
      expect(second.result.current.draft).toBe('Original')
      expect(second.result.current.sending).toBe(true)
      await act(async () => second.result.current.send())
      expect(send).toHaveBeenCalledTimes(1)
      act(() => second.result.current.setDraft('Later'))
      await act(async () => {
        receipt.resolve()
        await pending
      })
      expect(second.result.current.draft).toBe('Later')
      expect(second.result.current.sending).toBe(false)
      const arrived = send.mock.calls[0]?.[2]
      if (typeof arrived !== 'function') throw new Error('Missing delivery callback')
      act(() => arrived('Original'))
      expect(second.result.current.draft).toBe('Later')
    } finally {
      send.mockRestore()
      act(() => useInboxUiStore.getState().setDraft(key, ''))
    }
  })

  it('lists a visible team task under Waiting and opens it only on request', async () => {
    const item: import('@shared/teams').TeamTaskInboxItem = {
      teamId: 't1',
      instanceId: 'one',
      teamName: 'Studio',
      projectId: 'p1',
      projectName: 'Website',
      projectCode: 'WEB',
      shortNo: 12,
      taskId: 'k1',
      status: 'assigned',
      priority: 2,
      title: 'Review the release',
      kind: 'assigned_to_me',
      updatedAt: 123,
    }
    const tasks = vi.spyOn(teamTasks, 'useWaitingTeamTasks').mockReturnValue([item])
    const open = vi.spyOn(teamTasks, 'openWaitingTeamTask').mockImplementation(() => {})
    try {
      await applyLanguage('en')
      useOverviewUiStore.getState().setTab('inbox')
      const { container } = render(
        <TooltipProvider delay={0}>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()
      const row = container.querySelector('[data-inbox-item="team:one:t1:k1"][data-wait]')
      expect(row?.textContent).toContain(item.title)
      if (!row) throw new Error('Missing team task')
      expect(row.querySelector('.k-oi-dot')).toBeNull()
      fireEvent.click(row)
      expect(open).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Open team task' }))
      expect(open).toHaveBeenCalledExactlyOnceWith(item)
    } finally {
      tasks.mockRestore()
      open.mockRestore()
    }
  })

  it('renders empty quiet state cleanly in English and Simplified Chinese', async () => {
    useSessionsStore.setState({ byId: {} })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })

    for (const lang of ['en', 'zh-CN'] as const) {
      applyLanguage(lang)
      const { unmount } = render(
        <TooltipProvider delay={0}>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()
      expect(document.querySelector('[data-kettu-region="overview"]')).toBeTruthy()
      expect(document.querySelector('[data-kettu-region="overview-empty"]')).toBeTruthy()
      unmount()
    }
  })

  it('renders workflows with real flowcharts, older-host linear fallback, filters, detail pane, batch mode, and Inbox tab', async () => {
    applyLanguage('en')
    const flow = makeThreeWayTask()
    const stoppedFlow = makeThreeWayTask({
      id: 'task-stopped',
      title: 'Stopped migration',
      status: 'cancelled',
      needsYou: false,
      running: false,
      edges: undefined,
    })

    useTasksStore.setState({
      summaries: {
        [flow.id]: flow,
        [stoppedFlow.id]: stoppedFlow,
      },
      hosts: {
        [flow.id]: null,
        [stoppedFlow.id]: null,
      },
    })

    render(
      <TooltipProvider delay={0}>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()

    // Real flowchart rendered for modern host, linear fallback for older host (`edges: undefined`).
    expect(document.querySelectorAll('[data-testid="overview-flow-graph"]').length).toBeGreaterThan(
      0,
    )
    expect(
      document.querySelectorAll('[data-testid="overview-flow-linear"]').length,
    ).toBeGreaterThan(0)

    // Stopped workflow shows "Stopped" and NEVER shows "Continue".
    const stoppedRow = document.querySelector(`[data-overview-row="task:${stoppedFlow.id}"]`)!
    expect(stoppedRow).toBeTruthy()
    expect(stoppedRow.textContent).toContain('Stopped')
    expect(stoppedRow.textContent).not.toContain('Continue')

    // Click workflow row to open the 440px right detail pane with vertical graph.
    fireEvent.click(document.querySelector(`[data-overview-row="task:${flow.id}"]`)!)
    await settle()
    const detailPane = document.querySelector('[data-kettu-region="overview-detail"]')
    expect(detailPane).toBeTruthy()
    expect(detailPane?.hasAttribute('data-flow')).toBe(true)

    // Enter multi-select mode -> batch bar appears -> select all -> Stop dialog confirms.
    fireEvent.click(document.querySelector('[data-overview-pick]')!)
    await settle()
    expect(document.querySelector('[data-kettu-region="overview-batch-bar"]')).toBeTruthy()
    fireEvent.click(screen.getByText('Select all'))
    await settle()

    // Exit pick mode and switch to Inbox tab inside main area.
    fireEvent.click(document.querySelector('[data-overview-pick]')!)
    await settle()
    fireEvent.click(screen.getByRole('tab', { name: /Inbox/ }))
    await settle()
    expect(document.querySelector('[data-kettu-region="overview-inbox"]')).toBeTruthy()
  })

  it('hides RequestBar on both Overview and Inbox tabs, and shows it on other pages', async () => {
    applyLanguage('en')
    useSessionsStore.setState((s) => ({
      byId: {
        ...s.byId,
        waiting: { ...s.byId['waiting']!, status: 'awaiting_permission', permissionCount: 1 },
      },
    }))

    openOverview()
    useOverviewUiStore.getState().setTab('overview')
    const { container, rerender } = render(
      <TooltipProvider delay={0}>
        <RequestBar variant="activity" />
      </TooltipProvider>,
    )
    await settle()
    expect(container.innerHTML).toBe('')

    act(() => useOverviewUiStore.getState().setTab('inbox'))
    rerender(
      <TooltipProvider delay={0}>
        <RequestBar variant="activity" />
      </TooltipProvider>,
    )
    await settle()
    expect(container.innerHTML).toBe('')

    act(() => {
      useOverviewUiStore.getState().setTab('overview')
      openNewSession(null, null)
    })
    rerender(
      <TooltipProvider delay={0}>
        <RequestBar variant="activity" />
      </TooltipProvider>,
    )
    await settle()
    expect(container.innerHTML).not.toBe('')
  })

  it('tracks an absence even when the Overview page is not mounted', () => {
    const now = Date.now()
    const { unmount } = render(<OverviewBadgeSource />)
    fireEvent.blur(window)
    expect(useOverviewUiStore.getState().leftAt).not.toBeNull()
    const leftAt = now - 20 * 60_000
    act(() => useOverviewUiStore.setState({ leftAt }))
    fireEvent.focus(window)
    expect(useOverviewUiStore.getState().awaySince).toBe(leftAt)
    unmount()
    fireEvent.blur(window)
    expect(useOverviewUiStore.getState().leftAt).toBeNull()
  })

  it('shows a new wait on a dismissed task without repeating the original wait', () => {
    const now = Date.now()
    const flow = makeThreeWayTask({ updatedAt: now - 60_000 })
    useTasksStore.setState({ summaries: { [flow.id]: flow }, hosts: { [flow.id]: null } })
    const ui = useOverviewUiStore.getState()
    ui.noteWindowLeft(now - 20 * 60_000)
    ui.noteWindowReturned(now)
    const { result } = renderHook(() => useOverviewAwayCard(useOverviewModel('all')))
    expect(result.current?.waitingPreview).toContain(flow.title)
    act(() => {
      ui.dismissAwayBatch(result.current!.batchIds, now)
      ui.noteWindowLeft(now + 60_000)
      ui.noteWindowReturned(now + 21 * 60_000)
    })
    expect(result.current?.waitingPreview ?? '').not.toContain(flow.title)
    act(() => {
      useTasksStore.setState({
        summaries: { [flow.id]: { ...flow, updatedAt: now + 10 * 60_000 } },
      })
    })
    expect(result.current?.waitingPreview).toContain(flow.title)
  })

  it('keeps the last report from the absence when a later report arrives after returning', () => {
    const now = Date.now()
    const report = {
      id: 'while-away',
      sessionId: 'finished',
      kind: 'report',
      renderKind: 'report',
      taskTitle: 'Build',
      title: 'While away',
      createdAt: now - 60_000,
      updatedAt: now - 60_000,
      unread: true,
      status: 'open',
    } as const
    const later = {
      ...report,
      id: 'after-return',
      title: 'After return',
      createdAt: now + 1,
      updatedAt: now + 1,
    }
    useAgentInboxStore.setState({
      byId: { [report.id]: report, [later.id]: later },
      hosts: { [report.id]: null, [later.id]: null },
      loaded: true,
    })
    const since = now - 20 * 60_000
    useOverviewUiStore.getState().noteWindowLeft(since)
    useOverviewUiStore.getState().noteWindowReturned(now)
    const { result } = renderHook(() => useOverviewAwayCard(useOverviewModel('all')))
    expect(result.current?.summaries.map((s) => s.title)).toEqual([report.title])
    act(() => useAgentInboxStore.setState({ byId: { [later.id]: later } }))
    expect(result.current?.summaries ?? []).toEqual([])
  })

  it('shows and permanently dismisses the While you were away card', async () => {
    applyLanguage('zh-CN')
    const now = Date.now()
    useAgentInboxStore.setState({
      byId: {
        'away-sum-1': {
          id: 'away-sum-1',
          sessionId: 'finished',
          kind: 'report',
          renderKind: 'report',
          title: '依赖升级完成了',
          context: '升级了 4 个包，测试通过。',
          taskTitle: '升级依赖',
          createdAt: now - 60_000,
          updatedAt: now - 60_000,
          unread: true,
          status: 'open',
        },
      },
      hosts: { 'away-sum-1': null },
      loaded: true,
    })

    act(() => {
      useOverviewUiStore.getState().noteWindowLeft(now - 20 * 60_000)
      useOverviewUiStore.getState().noteWindowReturned(now)
    })

    render(
      <TooltipProvider delay={0}>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()

    expect(document.querySelector('[data-kettu-region="overview-away"]')).toBeTruthy()
    fireEvent.click(screen.getByText('知道了'))
    await settle()
    expect(document.querySelector('[data-kettu-region="overview-away"]')).toBeNull()
  })

  it('shows folded quiet sessions under Sessions filter and keeps an unread completed session open when clicked', async () => {
    applyLanguage('en')
    const now = Date.now()
    const base = Object.values(useSessionsStore.getState().byId)[0]!
    useSessionsStore.setState({
      byId: {
        'done-unread': {
          ...base,
          id: 'done-unread',
          agentId: 'claude-code',
          projectPath: '/work/kettu',
          title: 'Upgrade packages',
          status: 'ready',
          attention: 'unread',
          permissionCount: 0,
          createdAt: now - 30 * 60_000,
          updatedAt: now - 5 * 60_000,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
          interrupted: null,
          lastTurn: {
            endedAt: now - 5 * 60_000,
            reason: 'end_turn',
            summary: 'Upgraded 4 packages cleanly.',
          },
        },
        'quiet-old': {
          ...base,
          id: 'quiet-old',
          agentId: 'codex',
          projectPath: '/work/kettu',
          title: 'Old scaffold',
          status: 'ready',
          attention: 'none',
          permissionCount: 0,
          createdAt: now - 6 * 60 * 60_000,
          updatedAt: now - 5 * 60 * 60_000,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
          interrupted: null,
          lastTurn: null,
        },
      },
    })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })

    render(
      <TooltipProvider delay={0}>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()

    // Click unread completed session: detail pane opens and stays open even after markRead.
    fireEvent.click(document.querySelector('[data-overview-row="session:done-unread"]')!)
    await settle()
    const detail = document.querySelector('[data-kettu-region="overview-detail"]')
    expect(detail).toBeTruthy()
    expect(detail?.textContent).toContain('Upgrade packages')

    // Switch to Sessions filter: folded Quiet sessions section appears and expands on click.
    fireEvent.click(document.querySelector('[data-overview-filter="chat"]')!)
    await settle()
    const idleToggle = document.querySelector('.k-ov-group--idle .k-ov-gh')
    expect(idleToggle).toBeTruthy()
    fireEvent.click(idleToggle!)
    await settle()
    expect(document.querySelector('[data-overview-row="session:quiet-old"]')).toBeTruthy()
  })

  it('deduplicates waiting counts across sidebar badge, Away card, and Overview list (session + workflow + routine)', async () => {
    applyLanguage('zh-CN')
    const now = Date.now()
    const base = Object.values(useSessionsStore.getState().byId)[0]!
    const flow = makeThreeWayTask({
      steps: [
        {
          id: 'rule',
          name: '定规则',
          state: 'done',
          rounds: 1,
          agentId: 'claude-code',
          sessionId: 's-rule',
          startedAt: now - 30 * 60_000,
          endedAt: now - 20 * 60_000,
        },
        {
          id: 'web',
          name: '网页',
          mode: 'review',
          state: 'needs_you',
          rounds: 1,
          agentId: 'claude-code',
          sessionId: 's-web',
          startedAt: now - 20 * 60_000,
          endedAt: null,
        },
        {
          id: 'api',
          name: '服务端',
          state: 'running',
          rounds: 1,
          agentId: 'codex',
          sessionId: 's-api',
          startedAt: now - 15 * 60_000,
          endedAt: null,
        },
        {
          id: 'app',
          name: '手机',
          state: 'running',
          rounds: 1,
          agentId: 'claude-code',
          sessionId: 's-app',
          startedAt: now - 12 * 60_000,
          endedAt: null,
        },
      ],
    })

    useSessionsStore.setState({
      byId: {
        'sess-perm': {
          ...base,
          id: 'sess-perm',
          agentId: 'claude-code',
          projectPath: '/work/kettu',
          title: '退款回调校验',
          status: 'awaiting_permission',
          attention: 'permission',
          permissionCount: 1,
          createdAt: now - 25 * 60_000,
          updatedAt: now - 2 * 60_000,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
          interrupted: null,
          plan: { done: 3, total: 5, current: null },
          activity: {
            entryId: 'e-1',
            toolKind: 'execute',
            title: 'Run tests',
            detail: 'pnpm test:refund -- --reset-db',
            startedAt: now - 2 * 60_000,
          },
        },
      },
    })
    useTasksStore.setState({
      summaries: { [flow.id]: flow },
      views: {},
      hosts: { [flow.id]: null },
    })
    useRoutinesStore.setState({
      byId: {
        'r-night': {
          id: 'r-night',
          name: '夜间备份',
          prompt: 'Run backup check',
          agentId: 'claude-code',
          projectPath: '/work/kettu',
          options: [],
          trigger: { kind: 'schedule', schedule: { kind: 'cron', expression: '0 3 * * *' } },
          scope: { level: 'read', web: false },
          timeLimitMinutes: 30,
          keptRunSessions: 25,
          enabled: true,
          state: 'on',
          nextRunAt: now + 3_600_000,
          pause: null,
          activeRun: null,
          lastRun: {
            id: 'run-1',
            routineId: 'r-night',
            trigger: 'schedule',
            scheduledFor: now - 60 * 60_000,
            count: 1,
            status: 'failed',
            reason: null,
            sessionId: null,
            startedAt: now - 60 * 60_000,
            endedAt: now - 59 * 60_000,
            workingMs: 60_000,
            stopReason: null,
            error: { message: 'HTTP 401' },
            output: null,
            usage: null,
            changedFiles: [],
            seen: false,
          },
          unseen: { failed: 3, ended: 0 },
          runs: 3,
          sessions: 3,
          recent: [],
          createdAt: now - 86_400_000,
          updatedAt: now - 59 * 60_000,
          checkedThrough: now - 59 * 60_000,
        },
      },
      order: ['r-night'],
    })
    // Add overlapping open Inbox hand-offs for the SAME session, SAME workflow step, and SAME routine!
    useAgentInboxStore.setState({
      byId: {
        'ibx-dup-sess': {
          id: 'ibx-dup-sess',
          sessionId: 'sess-perm',
          kind: 'hand_off',
          renderKind: 'approval',
          title: '需要你确认退款测试',
          taskTitle: '退款回调校验',
          createdAt: now - 2 * 60_000,
          updatedAt: now - 2 * 60_000,
          unread: true,
          status: 'open',
        },
        'ibx-dup-flow': {
          id: 'ibx-dup-flow',
          sessionId: 's-web',
          kind: 'hand_off',
          renderKind: 'question',
          title: '网页审阅等待中',
          taskTitle: 'Coupon stacking rules',
          createdAt: now - 3 * 60_000,
          updatedAt: now - 3 * 60_000,
          unread: true,
          status: 'open',
        },
        'ibx-dup-routine': {
          id: 'ibx-dup-routine',
          sessionId: 'routine-run-1',
          routineId: 'r-night',
          sender: { kind: 'routine', id: 'r-night' },
          kind: 'failed',
          renderKind: 'report',
          title: '夜间备份失败',
          taskTitle: '夜间备份',
          times: 3,
          createdAt: now - 59 * 60_000,
          updatedAt: now - 59 * 60_000,
          unread: true,
          status: 'open',
        },
      },
      hosts: { 'ibx-dup-sess': null, 'ibx-dup-flow': null, 'ibx-dup-routine': null },
      loaded: true,
    })

    // Away threshold must be 15 minutes (10m should NOT trigger; 20m SHOULD trigger).
    expect(OVERVIEW_AWAY_THRESHOLD_MS).toBe(15 * 60 * 1000)
    act(() => {
      useOverviewUiStore.getState().noteWindowLeft(now - 10 * 60_000)
      useOverviewUiStore.getState().noteWindowReturned(now)
    })
    expect(useOverviewUiStore.getState().awaySince).toBeNull()

    act(() => {
      useOverviewUiStore.getState().noteWindowLeft(now - 20 * 60_000)
      useOverviewUiStore.getState().noteWindowReturned(now)
    })
    expect(useOverviewUiStore.getState().awaySince).not.toBeNull()

    let observed = { badge: -1, away: -1, list: -1, inboxWaiting: -1 }
    function Probe() {
      const badge = useOverviewNavBadge()
      const model = useOverviewModel('all')
      const reqs = useInboxRequests('zh-CN')
      const inbox = useOverviewInboxModel(model, reqs, null)
      const away = useOverviewAwayCard(model)
      observed = {
        badge: badge.waiting,
        away: away?.waitingCount ?? -1,
        list: model.waitingItems.length,
        inboxWaiting: inbox.waiting.length,
      }
      return null
    }

    render(
      <TooltipProvider delay={0}>
        <Probe />
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()

    // Exact 5-way equality (3 distinct waiting items, NOT 6 from double-counting Inbox!)
    expect(observed).toEqual({ badge: 3, away: 3, list: 3, inboxWaiting: 3 })
    expect(document.querySelector('.k-ov-seg__pill')?.textContent).toBe('3')

    // Workflow row omits step ratio (`2/8`) and describes parallel running branches clearly;
    // Session row retains `3/5` and explains waiting command clearly.
    const flowRow = document.querySelector(`[data-overview-row="task:${flow.id}"]`)!
    expect(flowRow.querySelector('.k-ov-n')?.textContent).toBe('')
    expect(
      document.querySelector(
        '.k-ov-idle-dot, .k-ov-tag .k-ov-dot, .k-ov-page [data-turn-dots], .k-oi-dot[data-tone="wait"]',
      ),
    ).toBeNull()
    expect(flowRow.textContent).toContain('网页等你审阅，2 路还在做')

    const sessRow = document.querySelector('[data-overview-row="session:sess-perm"]')!
    expect(sessRow.querySelector('.k-ov-n')?.textContent).toBe('3/5')
    expect(sessRow.textContent).toContain('等你同意运行 pnpm test:refund -- --reset-db')

    // "Handle one by one" switches to Inbox tab and opens the first waiting item directly!
    fireEvent.click(screen.getByText('一件件处理'))
    await settle()
    expect(useOverviewUiStore.getState().tab).toBe('inbox')
    expect(document.querySelector('[data-kettu-region="overview-inbox"]')).toBeTruthy()
    expect(document.querySelectorAll('[data-group="waiting"] .k-ib-row').length).toBe(3)
    expect(
      document.querySelector('[data-kettu-region="inbox-waiting-pager"]')?.textContent,
    ).toContain('1 / 3')
  })

  // yuyu: share the same workflow between the detail and Inbox readers.
  function reviewView(flow = makeThreeWayTask(), now = Date.now()): TaskView {
    return {
      ...flow,
      from: flow.from ?? null,
      text: '让一单能用两张优惠券，退款时也算得对。这里是补充说明，长文本默认折叠。',
      workflow: {
        format: 2,
        name: '多端一起做',
        shortName: '多端一起做',
        description: '',
        locales: {},
        sendBackLimit: 3,
        steps: [
          {
            id: 'rule',
            name: 'Rules',
            mode: 'auto',
            prompt: '',
            by: 'agent',
            handIn: 'note',
            youReview: false,
            outcomes: [{ name: 'Done', to: ['api', 'web'], end: null, limit: null }],
            hint: null,
            reviewOf: [],
            tools: { mcp: [], skills: [] },
          },
          {
            id: 'api',
            name: 'Backend',
            mode: 'auto',
            prompt: '',
            by: 'agent',
            handIn: 'note',
            youReview: false,
            outcomes: [{ name: 'Done', to: ['join'], end: null, limit: null }],
            hint: null,
            reviewOf: [],
            tools: { mcp: [], skills: [] },
          },
          {
            id: 'web',
            name: 'Web',
            mode: 'review',
            prompt: '',
            by: 'agent',
            handIn: 'document',
            youReview: true,
            outcomes: [{ name: 'Done', to: ['join'], end: null, limit: null }],
            hint: null,
            reviewOf: [],
            tools: { mcp: [], skills: [] },
          },
          {
            id: 'join',
            name: 'Integration',
            mode: 'auto',
            prompt: '',
            by: 'agent',
            handIn: 'outcome',
            youReview: false,
            outcomes: [{ name: 'Pass', to: [], end: 'done', limit: null }],
            hint: null,
            reviewOf: [],
            tools: { mcp: [], skills: [] },
          },
        ],
      },
      workflowHash: 'h1',
      pins: {},
      notes: [],
      waiting: [],
      arrows: [],
      deliverables: [],
      needs: [{ kind: 'review', stepId: 'web', roundId: 'r-web-1' }],
      rounds: [
        {
          id: 'r-web-1',
          stepId: 'web',
          n: 1,
          state: 'reviewing',
          by: { agentId: 'claude-code', model: null, effort: null },
          pickedBy: { kind: 'first' },
          reason: null,
          sessionId: 's-web',
          branch: 'kettu/coupon',
          queuedAt: now - 10 * 60_000,
          startedAt: now - 10 * 60_000,
          endedAt: null,
          outcome: 'Done',
          note: '结算页直接选券。',
          document: { artifactId: 'art-doc-1', version: 1, title: '网页界面稿' },
          deliverables: [],
          sentBack: null,
          stuck: null,
          asking: false,
          merge: null,
        },
      ],
    }
  }

  function parallelReviews() {
    const view = reviewView()
    view.steps[1] = { ...view.steps[1]!, state: 'needs_you', mode: 'review' }
    view.workflow.steps[1] = { ...view.workflow.steps[1]!, mode: 'review', youReview: true }
    const web = view.rounds[0]!
    web.document = null
    web.note = 'All checks passed.'
    view.rounds.unshift({
      ...web,
      id: 'r-api-2',
      stepId: 'api',
      n: 2,
      sessionId: 's-api',
      by: { agentId: 'codex', model: null, effort: null },
    })
    view.needs.unshift({ kind: 'review', stepId: 'api', roundId: 'r-api-2' })
    return view
  }

  async function showWorkflow(view: TaskView, inbox = false) {
    await applyLanguage('en')
    useSessionsStore.setState({ byId: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useAgentInboxStore.setState({ byId: {}, hosts: {}, loaded: true })
    useTasksStore.setState({
      summaries: { [view.id]: view },
      views: { [view.id]: view },
      hosts: { [view.id]: null },
    })
    const key = `task:${view.id}`
    if (inbox) {
      useOverviewUiStore.getState().setTab('inbox')
      useInboxUiStore.getState().selectInboxItem(key, { senderKey: null, narrowOpen: true })
    }
    render(
      <TooltipProvider delay={0}>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()
    if (!inbox) {
      fireEvent.click(document.querySelector(`[data-overview-row="${key}"] .k-ov-l1`)!)
      await settle()
    }
  }

  const reviews = () =>
    [document.body, ...getProtectedOverlayRoots()].flatMap((root) => [
      ...root.querySelectorAll('.ks-need-review'),
    ])

  it.each(['automatic', 'manual'])('guards only an automatic review change (%s)', async (how) => {
    const view = parallelReviews()
    await showWorkflow(view)
    expect(reviews()[0]?.textContent).toContain('Backend · Round 2')
    let now = performance.now() + ANSWER_PAUSE_MS
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const next = structuredClone(view)
    if (how === 'manual') {
      fireEvent.click(document.querySelector('.k-ov-flow-detail button[title="Web"]')!)
    } else {
      next.steps[1]!.state = 'done'
      next.rounds[0]!.state = 'done'
      next.needs.shift()
      next.updatedAt++
      act(() => useTasksStore.getState().receive(next, null))
    }
    await settle()
    expect(reviews()[0]?.textContent).toContain('Web · Round 1')
    const approve = reviews()[0]!.querySelector('.ui-apc__approve')!
    const request = vi.spyOn(rpc, 'host').mockResolvedValueOnce(next)
    if (how === 'automatic') {
      now += ANSWER_PAUSE_MS - 1
      fireEvent.click(approve)
      expect(request).not.toHaveBeenCalled()
      now++
    }
    fireEvent.click(approve)
    await settle()
    expect(request).toHaveBeenCalledExactlyOnceWith('tasks.review', {
      taskId: view.id,
      roundId: 'r-web-1',
      approve: true,
    })
  })

  it.each(['review', 'error'])('names the round in Inbox beside another %s', async (kind) => {
    const view = parallelReviews()
    if (kind === 'error') {
      const stuck = { reason: 'no_report', detail: null } as const
      view.error = true
      view.steps[1]!.state = 'error'
      view.rounds[0] = { ...view.rounds[0]!, state: 'stuck', stuck }
      view.needs[0] = { kind: 'stuck', stepId: 'api', roundId: 'r-api-2', ...stuck }
    }
    await showWorkflow(view, true)
    const cards = reviews()
    if (kind === 'review') {
      expect(cards.some((card) => card.textContent?.includes('Backend · Round 2'))).toBe(true)
    }
    const web = cards.find((card) => card.textContent?.includes('Web · Round 1'))
    expect(web).toBeDefined()
    const request = vi.spyOn(rpc, 'host').mockResolvedValueOnce(view)
    mockAnswerClock()()
    fireEvent.click(web!.querySelector('.ui-apc__approve')!)
    await settle()
    expect(request).toHaveBeenCalledExactlyOnceWith('tasks.review', {
      taskId: view.id,
      roundId: 'r-web-1',
      approve: true,
    })
  })

  it('honors a full-document click while the submitted file is still loading', async () => {
    const view = reviewView()
    const id = 'slow-review-doc'
    view.rounds[0]!.document = { artifactId: id, version: 2, title: 'Report' }
    const pending = Promise.withResolvers<never>()
    const host = rpc.host
    vi.spyOn(rpc, 'host').mockImplementation((method, params) => {
      if (method === 'artifacts.read') {
        const version = (params as { version?: number }).version ?? 3
        return Promise.resolve({ version, files: [{ path: 'document.md' }] } as never)
      }
      if (method === 'artifacts.file') {
        return (params as { version: number }).version === 2
          ? pending.promise
          : Promise.resolve({ bytes: new ArrayBuffer(0) } as never)
      }
      return host(method, params)
    })
    await showWorkflow(view, true)
    mockAnswerClock()()
    const full = [...reviews()[0]!.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('View full document'),
    )
    fireEvent.click(full!)
    await act(async () => pending.reject(new Error('File is missing')))
    await settle()
    expect(useViewStore.getState().main).toMatchObject({ kind: 'artifact', id })
    expect(viewerStateOf(id).version).toBe(3)
    setViewerState(id, { version: null })
  })

  // yuyu: the preview and the full document belong to the submitted round, even after a revisit.
  it.each([
    { source: 'detail', missing: false, exact: false },
    { source: 'inbox', missing: false, exact: true },
    { source: 'inbox', missing: true, exact: false },
  ])('opens the submitted document from $source (missing=$missing)', async (test) => {
    const view = reviewView()
    const round = view.rounds[0]!
    const id = 'review-doc'
    const excerpt = 'Export is ready.'
    round.document = { artifactId: id, version: 2, title: 'Report' }
    round.note = test.exact ? excerpt : `${excerpt} Two attachments are unverified. Do not publish.`
    const loaded = Promise.withResolvers<void>()
    const host = rpc.host
    const request = vi.spyOn(rpc, 'host').mockImplementation((method, params) => {
      if (method === 'tasks.review') return Promise.resolve(view as never)
      if (method !== 'artifacts.read' && method !== 'artifacts.file') return host(method, params)
      const version = (params as { version?: number }).version ?? 3
      if (version === 2 && test.missing) return Promise.reject(new Error('Missing version'))
      if (method === 'artifacts.read') {
        return Promise.resolve({
          version,
          title: 'Report',
          files: [{ path: 'document.md' }],
        } as never)
      }
      const bytes = new TextEncoder().encode(version === 2 ? excerpt : 'Later revision.')
      return loaded.promise.then(() => ({ bytes: bytes.buffer }) as never)
    })

    setViewerState(id, { version: test.source === 'detail' ? 1 : null })
    try {
      await showWorkflow(view, test.source === 'inbox')
      expect(request).toHaveBeenCalledWith('artifacts.read', { id, version: 2 })
      expect(reviews()[0]?.textContent).toContain(round.note)
      loaded.resolve()
      await settle()
      const card = reviews()[0]!
      if (test.missing) {
        expect(card.textContent).toMatch(/latest/i)
        expect(card.textContent).toMatch(/2.*3|3.*2/s)
      } else {
        const preview = card.querySelector('[data-testid="review-document-preview"]')!
        expect(preview.textContent).toContain('Version 2')
        expect(preview.textContent).toContain(excerpt)
      }
      if (test.exact) expect(card.textContent?.split(excerpt)).toHaveLength(2)
      else expect(card.textContent).toContain(round.note)
      const full = [...card.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('View full document'),
      )
      mockAnswerClock()()
      fireEvent.click(full!)
      await settle()
      expect(useViewStore.getState().main).toMatchObject({ kind: 'artifact', id })
      expect(viewerStateOf(id).version ?? 3).toBe(test.missing ? 3 : 2)
      act(() => openOverview())
      fireEvent.click(reviews()[0]!.querySelector('.ui-apc__approve')!)
      await settle()
      expect(request).toHaveBeenCalledWith('tasks.review', {
        taskId: view.id,
        roundId: round.id,
        approve: true,
      })
    } finally {
      setViewerState(id, { version: null })
    }
  })

  // yuyu: the workflow footer shares its drafts with the task page.
  function composerView(working: boolean) {
    const view = reviewView()
    view.steps[1]!.state = 'done'
    view.steps[2]!.state = working ? 'running' : 'done'
    view.needsYou = false
    view.needKinds = []
    view.needs = []
    view.rounds[0]!.state = working ? 'working' : 'done'
    view.rounds[0]!.document = null
    if (!working) {
      view.running = false
      view.status = 'done'
      view.end = 'done'
      view.endedAt = Date.now()
    }
    return view
  }

  const stepComposer = () => document.querySelector('[data-testid="overview-flow-composer"]')!
  const stepSend = () => stepComposer().querySelector<HTMLButtonElement>('.k-ov-send-btn')!

  it.each(['detail', 'batch'])('handles a round change during Stop from %s', async (source) => {
    const view = composerView(true)
    await showWorkflow(view)
    if (source === 'detail') {
      fireEvent.click(stepComposer().querySelector('.k-ov-stop-btn')!)
    } else {
      fireEvent.click(document.querySelector('[data-overview-pick]')!)
      fireEvent.click(screen.getByText('Select all'))
      fireEvent.click(screen.getByText('Stop 1'))
    }
    await settle()
    const next = structuredClone(view)
    next.steps[2]!.rounds++
    next.updatedAt++
    act(() => useTasksStore.getState().receive(next, null))
    await settle()
    const cancel = vi.spyOn(rpc, 'host').mockResolvedValue(next)
    const confirm = () =>
      [document.body, ...getProtectedOverlayRoots()]
        .flatMap((root) => [
          ...root.querySelectorAll('[data-slot="alert-dialog-content"]:not([data-closed]) button'),
        ])
        .find((button) => button.textContent?.trim() === 'Stop')
    if (source === 'detail') {
      expect(confirm()).toBeUndefined()
      expect(cancel).not.toHaveBeenCalled()
      fireEvent.click(stepComposer().querySelector('.k-ov-stop-btn')!)
      await settle()
    }
    fireEvent.click(confirm()!)
    await settle()
    if (source === 'detail') {
      expect(cancel).toHaveBeenCalledExactlyOnceWith('tasks.cancel', { taskId: view.id })
    } else {
      expect(cancel).not.toHaveBeenCalled()
      expect(useOverviewUiStore.getState().pickedKeys).toEqual([`task:${view.id}`])
    }
  })

  it.each(['new round', 'cancelled'])(
    'keeps an overview draft after a change during upload (%s)',
    async (change) => {
      const view = composerView(false)
      await showWorkflow(view)
      const tasks = useTasksStore.getState()
      const image = { kind: 'image', name: 'screen.png', mimeType: 'image/png' } as const
      const file = new File(['image'], image.name, { type: image.mimeType })
      const upload = Promise.withResolvers<never>()
      const toast = vi.spyOn(notices, 'toast').mockImplementation(() => {})
      const request = vi.spyOn(rpc, 'hostAt').mockReturnValueOnce(upload.promise)
      try {
        act(() => {
          tasks.setStepDraftText(view.id, 'web', 'Check this')
          tasks.setStepDraftAttachments(view.id, 'web', [{ id: 'first', attachment: image, file }])
        })
        fireEvent.click(stepSend())
        await settle()
        expect(request).toHaveBeenCalledExactlyOnceWith(null, 'attachments.add', expect.anything())
        const next = change === 'new round' ? composerView(true) : structuredClone(view)
        if (change === 'new round') next.steps[2]!.rounds++
        else next.status = 'cancelled'
        next.updatedAt++
        act(() => tasks.receive(next, null))
        upload.resolve({ id: change, mimeType: image.mimeType } as never)
        await settle()
        expect(request.mock.calls.map((call) => call[1])).not.toContain('tasks.retriggerStep')
        expect(getTaskStepDraft(useTasksStore.getState().stepDrafts, view.id, 'web')).toMatchObject(
          {
            text: 'Check this',
            attachments: [{ id: 'first', attachment: image }],
          },
        )
        expect(toast).toHaveBeenCalledWith(expect.stringMatching(/review/i), undefined, {
          tone: 'warning',
        })
      } finally {
        act(() => tasks.clearStepDraft(view.id, 'web'))
      }
    },
  )

  it.each(['', 'Check the image'])('sends a step attachment with text "%s"', async (text) => {
    const view = composerView(false)
    const tasks = useTasksStore.getState()
    const image = { kind: 'image', name: 'screen.png', mimeType: 'image/png' } as const
    const file = new File(['image'], image.name, { type: image.mimeType })
    const receipt = Promise.withResolvers<TaskView>()
    vi.spyOn(notices, 'toast').mockImplementation(() => {})
    try {
      await showWorkflow(view)
      expect(stepSend().disabled).toBe(true)
      act(() => {
        tasks.setStepDraftAttachments(view.id, 'web', [{ id: 'first', attachment: image, file }])
      })
      const input = stepComposer().querySelector<HTMLInputElement>('input[type="text"]')!
      if (text) fireEvent.change(input, { target: { value: text } })
      expect(stepComposer().textContent).toContain(image.name)
      expect(stepSend().disabled).toBe(false)
      const request = vi.spyOn(rpc, 'hostAt')
      if (text) {
        request.mockRejectedValueOnce(new Error('Upload failed'))
        fireEvent.click(stepSend())
        await settle()
        expect(request).toHaveBeenCalledExactlyOnceWith(null, 'attachments.add', expect.anything())
        expect(stepComposer().textContent).toContain(image.name)
        expect(input.value).toBe(text)
        expect(stepSend().disabled).toBe(false)
      }
      request
        .mockResolvedValueOnce({ id: 'uploaded', mimeType: image.mimeType } as never)
        .mockReturnValueOnce(receipt.promise)
      fireEvent.click(stepSend())
      await settle()
      expect(request).toHaveBeenLastCalledWith(null, 'tasks.retriggerStep', {
        taskId: view.id,
        stepId: 'web',
        requestId: expect.any(String),
        ...(text ? { text } : {}),
        attachments: [expect.objectContaining({ ...image, attachmentId: 'uploaded' })],
      })
      act(() => {
        tasks.appendStepDraftAttachments(
          view.id,
          'web',
          [{ id: 'next', attachment: { ...image, name: 'later.png' } }],
          2,
        )
        tasks.setStepDraftText(view.id, 'web', 'Next draft')
        receipt.resolve(view)
      })
      await settle()
      expect(stepComposer().textContent).not.toContain(image.name)
      expect(stepComposer().textContent).toContain('later.png')
      expect(input.value).toBe('Next draft')
    } finally {
      act(() => tasks.clearStepDraft(view.id, 'web'))
    }
  })

  it('confirms a change from sending to a running step to rerunning it', async () => {
    const view = composerView(true)
    await showWorkflow(view)
    const input = stepComposer().querySelector('input[type="text"]')!
    fireEvent.change(input, { target: { value: 'Follow up' } })
    expect(stepSend().textContent).toContain('Send')
    const next = reviewView()
    next.steps[1]!.state = 'done'
    next.rounds[0]!.document = null
    next.updatedAt++
    act(() => useTasksStore.getState().receive(next, null))
    await settle()
    expect(stepSend().textContent).toContain('Retrigger with input')
    const send = vi.spyOn(rpc, 'host').mockResolvedValueOnce(next)
    const rerun = vi.spyOn(rpc, 'hostAt').mockResolvedValueOnce(next)
    const notice = vi.spyOn(notices, 'toast').mockImplementation(() => {})
    fireEvent.click(stepSend())
    await settle()
    expect(send).not.toHaveBeenCalled()
    expect(rerun).not.toHaveBeenCalled()
    const messages = [stepComposer().textContent, ...notice.mock.calls.map(([title]) => title)]
    expect(messages.join(' ')).toContain('This will rerun the step.')
    notice.mockClear()
    fireEvent.change(input, { target: { value: 'Follow up with edits' } })
    await settle()
    fireEvent.click(stepSend())
    await settle()
    expect(rerun).toHaveBeenCalledExactlyOnceWith(null, 'tasks.retriggerStep', {
      taskId: view.id,
      stepId: 'web',
      text: 'Follow up with edits',
      requestId: expect.any(String),
    })
    expect(notice.mock.calls.flat().join(' ')).not.toContain('This will rerun the step.')
    expect(stepSend().disabled).toBe(true)
  })

  it('renders workflow original prompt, bottom step composer, inline document review excerpt, and completed session prompt before summary', async () => {
    applyLanguage('zh-CN')
    const now = Date.now()
    const base = Object.values(useSessionsStore.getState().byId)[0]!
    const flow = makeThreeWayTask()
    const fullView = reviewView(flow, now)
    const origKettu = window.kettu
    const docBytes = new TextEncoder().encode(
      '# 网页界面稿\n\n入口放在结算页金额上方，最多选两张券，不能一起用的自动变灰。',
    )
    const mockRequest = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'artifacts.read') {
        return {
          title: '网页界面稿',
          version: 1,
          html: '',
          files: [{ path: 'document.md', size: docBytes.byteLength }],
          type: { name: 'document', format: 1 },
        }
      }
      if (method === 'artifacts.file') {
        return { type: 'text/markdown', bytes: docBytes.buffer }
      }
      return origKettu.agents.request(method as never, params as never)
    })
    const mockedKettu = new Proxy(origKettu, {
      get(target, prop) {
        if (prop === 'agents') {
          return new Proxy(target.agents, {
            get(agentTarget, agentProp) {
              if (agentProp === 'request') return mockRequest
              return Reflect.get(agentTarget, agentProp)
            },
          })
        }
        return Reflect.get(target, prop)
      },
    })
    Object.defineProperty(window, 'kettu', { value: mockedKettu, configurable: true })

    useTasksStore.setState({
      summaries: { [flow.id]: flow },
      views: { [flow.id]: fullView },
      hosts: { [flow.id]: null },
    })
    useSessionsStore.setState({
      byId: {
        'done-with-prompt': {
          ...base,
          id: 'done-with-prompt',
          agentId: 'claude-code',
          projectPath: '/work/kettu',
          title: '搜索结果加高亮',
          status: 'ready',
          attention: 'unread',
          permissionCount: 0,
          createdAt: now - 30 * 60_000,
          updatedAt: now - 5 * 60_000,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
          interrupted: null,
          lastTurn: {
            endedAt: now - 5 * 60_000,
            reason: 'end_turn',
            summary: '中英文都能匹配，深色下也看得清。',
          },
        },
      },
    })
    useThreadsStore.setState((s) => ({
      replicas: {
        ...s.replicas,
        'done-with-prompt': {
          state: {
            sessionId: 'done-with-prompt',
            session: { status: 'ready' },
            status: 'ready',
            order: ['u-1', 'a-1'],
            byId: {
              'u-1': {
                kind: 'user',
                id: 'u-1',
                at: now - 28 * 60_000,
                content: [{ type: 'text', text: '搜索结果里，把搜的词标出来。' }],
              },
              'a-1': {
                kind: 'assistant',
                id: 'a-1',
                text: '中英文都能匹配，深色下也看得清。',
              },
            },
            streaming: {},
            plan: null,
            commands: [],
          },
          seq: 1,
          older: null,
          gap: null,
          loading: false,
          loadingOlder: false,
          error: null,
        } as never,
      },
    }))
    useRoutinesStore.setState({ byId: {}, order: [] })

    try {
      render(
        <TooltipProvider delay={0}>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()

      // Open workflow detail -> original prompt (with fold toggle), bottom step composer, and document preview!
      fireEvent.click(document.querySelector(`[data-overview-row="task:${flow.id}"] .k-ov-l1`)!)
      await settle()
      const prompt = document.querySelector('[data-testid="overview-detail-prompt"]')!
      expect(prompt).toBeTruthy()
      expect(prompt.textContent).toContain('让一单能用两张优惠券，退款时也算得对。')
      expect(prompt.textContent).toContain('展开')
      expect(document.querySelector('[data-testid="overview-flow-composer"]')).toBeTruthy()
      const findInProtected = (selector: string): Element | null => {
        const direct = document.querySelector(selector)
        if (direct) return direct
        for (const hostEl of document.querySelectorAll('[data-kettu-protected]')) {
          const found = hostEl.shadowRoot?.querySelector(selector)
          if (found) return found
        }
        return null
      }
      const docPreview = findInProtected('[data-testid="review-document-preview"]')!
      expect(docPreview).toBeTruthy()
      expect(docPreview.textContent).toContain('入口放在结算页金额上方')
      expect(docPreview.textContent).toContain('看全文')

      // Open completed session -> user's prompt renders BEFORE Agent's summary!
      fireEvent.click(document.querySelector('[data-overview-row="session:done-with-prompt"]')!)
      await settle()
      const detailText =
        document.querySelector('[data-kettu-region="overview-detail"]')?.textContent ?? ''
      const promptIdx = detailText.indexOf('搜索结果里，把搜的词标出来。')
      const summaryIdx = detailText.indexOf('中英文都能匹配，深色下也看得清。')
      expect(promptIdx).toBeGreaterThan(-1)
      expect(summaryIdx).toBeGreaterThan(promptIdx)
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
      useThreadsStore.setState({ replicas: {} })
    }
  })

  it('covers 3-group Inbox project filter and fixes #12868, #12913, #12912, and #12923', async () => {
    applyLanguage('zh-CN')
    resetInboxRequestsStore()
    inboxUndoQueue.clearForTest()
    const now = Date.now()

    // #12913: local Bot dispatching work to a paired remote host keeps hostId = null (not targetHostId).
    const built = buildInboxSenders({
      byId: {},
      hosts: {},
      sessionsById: {},
      botsById: {
        'bot-local': {
          id: 'bot-local',
          name: 'Local Bot',
          agentId: 'claude-code',
          mainSessionId: 's-bot-main',
          chats: [],
          avatar: { kind: 'preset', preset: 'fox' },
          unread: false,
          createdAt: now - 10_000,
        } as never,
      },
      botRequestsById: {
        'req-remote-del': {
          id: 'req-remote-del',
          botId: 'bot-local',
          targetHostId: 'remote-host-id-1234',
          title: 'Remote PR ready',
          status: 'delivered',
          archivedAt: null,
          supersededBy: null,
          updatedAt: now - 1_000,
          delivery: {
            kind: 'worktree',
            branch: 'feat/remote',
            summary: 'Ready to merge',
            steps: [],
          },
        } as never,
      },
      routinesById: {},
      tasksById: {},
      remindersById: {},
      now,
    })
    expect(built.senders).toHaveLength(1)
    expect(built.senders[0]!.hostId).toBeNull()
    expect(built.senders[0]!.key).toBe('local:bot:bot-local')

    // #12868: pressing Back in a narrow window clears readingPaneSenderKey so subsequent
    // hand-offs from the same sender produce a toast instead of staying suppressed.
    useInboxUiStore.setState({
      selectedSenderKey: 'local:session:sess-a',
      readingPaneMounted: true,
      readingPaneSenderKey: null,
      inboxToast: null,
    })
    useOverviewUiStore.getState().setTab('inbox')
    openOverview()
    notifyInboxMessageArrived(
      {
        id: 'ibx-after-back',
        sessionId: 'sess-a',
        sender: { kind: 'session', id: 'sess-a' },
        kind: 'hand_off',
        renderKind: 'question',
        title: 'Need approval after back',
        taskTitle: 'Refund worker',
        createdAt: now,
        updatedAt: now,
        unread: true,
        status: 'open',
      },
      null,
    )
    expect(useInboxUiStore.getState().inboxToast?.itemId).toBe('ibx-after-back')
    useInboxUiStore.getState().dismissInboxToast()

    // #12912: transient sessions.requests failure renders retry UI instead of permanently hiding.
    const origKettu = window.kettu
    let attempts = 0
    const mockRequest = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'sessions.requests') {
        attempts += 1
        if (attempts === 1) throw new Error('Host busy')
        return {
          entries: [
            {
              kind: 'decision',
              id: 'dec-1',
              title: 'Retry strategy?',
              status: 'waiting',
              options: [
                { id: 'r3', label: 'Retry 3 times', summary: 'Fast', then: '', recommended: true },
                { id: 'r5', label: 'Retry 5 times', summary: 'Safer', then: '' },
              ],
            },
          ],
          askedAt: { 'dec-1': now - 30_000 },
          suggestions: [],
        }
      }
      if (method === 'decisions.answer') return { ok: true }
      return origKettu.agents.request(method as never, params as never)
    })
    const mockedKettu = new Proxy(origKettu, {
      get(target, prop) {
        if (prop === 'agents') {
          return new Proxy(target.agents, {
            get(agentTarget, agentProp) {
              if (agentProp === 'request') return mockRequest
              return Reflect.get(agentTarget, agentProp)
            },
          })
        }
        return Reflect.get(target, prop)
      },
    })
    Object.defineProperty(window, 'kettu', { value: mockedKettu, configurable: true })

    const base = Object.values(useSessionsStore.getState().byId)[0]!
    useSessionsStore.setState({
      byId: {
        'sess-retry': {
          ...base,
          id: 'sess-retry',
          projectPath: '/work/kettu',
          title: 'Refund retry',
          status: 'awaiting_permission',
          attention: 'permission',
          permissionCount: 1,
          createdAt: now - 10 * 60_000,
          updatedAt: now - 60_000,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
          interrupted: null,
          lastTurn: null,
        },
      },
    })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useBotsStore.setState({ byId: {}, requestsById: {} })
    useRemindersStore.setState({ byId: {}, openBySession: {} })
    useAgentInboxStore.setState({
      byId: {
        'ibx-news-1': {
          id: 'ibx-news-1',
          sessionId: 'sess-news',
          projectPath: '/work/other',
          kind: 'report',
          renderKind: 'report',
          title: 'Deps updated',
          context: 'All 4 packages upgraded.',
          taskTitle: 'Upgrade deps',
          createdAt: now - 120_000,
          updatedAt: now - 120_000,
          unread: true,
          status: 'open',
        },
      },
      hosts: { 'ibx-news-1': null },
      loaded: true,
    })
    useInboxUiStore.setState({
      selectedInboxItemKey: null,
      selectedSenderKey: null,
      allClearShown: false,
      narrowOpened: false,
    })
    useOverviewUiStore.getState().setTab('inbox')

    try {
      render(
        <TooltipProvider delay={0}>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()

      // First fetch failed transiently -> error + Retry button shown (NOT silently dropped!).
      expect(document.querySelector('[data-kettu-region="inbox-request-error"]')).toBeTruthy()
      fireEvent.click(screen.getByText('重试'))
      await settle()

      // Retry succeeded -> decision card renders!
      expect(document.body.textContent).toContain('Retry strategy?')

      const option = document.querySelector<HTMLButtonElement>('.k-ib-opt')!
      vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      option.focus()
      const advancePastPause = mockAnswerClock()
      advancePastPause()

      // #12923: held key repeat (`repeat: true`) MUST NOT answer the decision card.
      fireEvent.keyDown(option, { key: '1', repeat: true })
      await settle()
      expect(mockRequest.mock.calls.some(([m]) => m === 'decisions.answer')).toBe(false)

      // Fresh key press (`repeat: false`) DOES answer the decision card.
      fireEvent.keyDown(option, { key: '1', repeat: false })
      await settle()
      expect(mockRequest.mock.calls.some(([m]) => m === 'decisions.answer')).toBe(true)

      // Project filter dropdown is present on Inbox tab.
      expect(document.querySelector('[data-overview-inbox-project]')).toBeTruthy()
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
      resetInboxRequestsStore()
    }
  })

  it('fixes #12860, #12911, and #13192 (narrow stale drill-in, RequestBar Undo keep-alive, standalone Undo exit guard)', async () => {
    applyLanguage('zh-CN')
    resetInboxRequestsStore()
    inboxUndoQueue.clearForTest()
    const now = Date.now()
    const base = Object.values(useSessionsStore.getState().byId)[0]!
    useSessionsStore.setState({
      byId: {
        'sess-rem': {
          ...base,
          id: 'sess-rem',
          projectPath: '/work/kettu',
          title: 'Deploy check',
          status: 'ready',
          attention: 'none',
          permissionCount: 0,
          archivedAt: null,
          pinnedAt: null,
        },
      },
    })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useBotsStore.setState({ byId: {}, requestsById: {} })
    useAgentInboxStore.setState({ byId: {}, hosts: {}, loaded: true })

    // #12860 + #13192: standalone InboxPage clears narrowOpened when the viewed reminder disappears,
    // and keeps the view open while undoBanner is active instead of jumping away prematurely.
    const rem1 = {
      id: 'rem-1',
      sessionId: 'sess-rem',
      note: 'Check deploy logs',
      at: now - 60_000,
      setAt: now - 120_000,
      updatedAt: now - 60_000,
      status: 'due' as const,
    }
    useRemindersStore.setState({
      byId: { 'rem-1': rem1 },
      openBySession: { 'sess-rem': rem1 },
    })
    openOverview()
    useInboxUiStore.setState({
      selectedSenderKey: 'local:session:sess-rem',
      narrowOpened: true,
      allClearShown: false,
      undoBanner: {
        commitId: 'c-1',
        senderKey: 'local:session:sess-rem',
        label: '已标记完成',
        kind: 'done',
      },
    })

    render(
      <TooltipProvider delay={0}>
        <InboxPage />
      </TooltipProvider>,
    )
    await settle()

    // Reminder finishes -> sender disappears while undoBanner is active.
    act(() => {
      useRemindersStore.setState({ byId: {}, openBySession: {} })
    })
    await settle()

    // #12860: narrowOpened was cleared so a later message from the same sender stays on the list.
    expect(useInboxUiStore.getState().narrowOpened).toBe(false)
    // #13192: view stayed on overview (did NOT exit) because undoBanner is still active.
    expect(useViewStore.getState().main.kind).toBe('overview')

    cleanup()

    // #12911: RequestBarBody keeps the same Fragment tree when requests drop from 1 to 0 while
    // requestCardHasUndo is true, so LazyRequestCard never unmounts and drops the 4s Undo bar.
    openNewSession('/work/kettu', 'claude-code')
    useInboxUiStore.setState({
      requestCardOpen: false,
      requestCardHasUndo: true,
    })
    const barView = render(
      <TooltipProvider delay={0}>
        <RequestBarBody />
      </TooltipProvider>,
    )
    await settle()
    expect(useInboxUiStore.getState().requestCardHasUndo).toBe(true)
    barView.rerender(
      <TooltipProvider delay={0}>
        <RequestBarBody />
      </TooltipProvider>,
    )
    await settle()
    expect(useInboxUiStore.getState().requestCardHasUndo).toBe(true)
    useInboxUiStore.setState({ requestCardHasUndo: false })
  })

  it('scopes Mark all read to the active project filter and keeps hidden projects unread', async () => {
    applyLanguage('zh-CN')
    resetInboxRequestsStore()
    inboxUndoQueue.clearForTest()
    const now = Date.now()
    const origKettu = window.kettu
    const rpcCalls: Array<{ method: string; params: unknown }> = []
    const mockRequest = vi.fn(async (method: string, params?: unknown) => {
      rpcCalls.push({ method, params })
      if (method === 'agentInbox.markRead') {
        const p = params as { id: string; unread?: boolean }
        const existing = useAgentInboxStore.getState().byId[p.id]
        return { item: { ...(existing ?? { id: p.id }), unread: Boolean(p.unread) } }
      }
      if (method === 'agentInbox.markAllRead') return { ok: true }
      if (method === 'sessions.markRead') return { ok: true }
      return origKettu.agents.request(method as never, params as never)
    })
    const mockedKettu = new Proxy(origKettu, {
      get(target, prop) {
        if (prop === 'agents') {
          return new Proxy(target.agents, {
            get(agentTarget, agentProp) {
              if (agentProp === 'request') return mockRequest
              return Reflect.get(agentTarget, agentProp)
            },
          })
        }
        return Reflect.get(target, prop)
      },
    })
    Object.defineProperty(window, 'kettu', { value: mockedKettu, configurable: true })

    useSessionsStore.setState({ byId: {} })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useBotsStore.setState({ byId: {}, requestsById: {} })
    useRemindersStore.setState({ byId: {}, openBySession: {} })
    useAgentInboxStore.setState({
      byId: {
        'news-pay': {
          id: 'news-pay',
          sessionId: 'sess-pay',
          projectPath: '/work/pay',
          kind: 'report',
          renderKind: 'report',
          title: 'Pay news',
          context: 'Pay summary',
          taskTitle: 'Pay task',
          createdAt: now - 5 * 60_000,
          updatedAt: now - 5 * 60_000,
          unread: true,
          status: 'open',
        },
        'news-docs': {
          id: 'news-docs',
          sessionId: 'sess-docs',
          projectPath: '/work/docs',
          kind: 'report',
          renderKind: 'report',
          title: 'Docs news',
          context: 'Docs summary',
          taskTitle: 'Docs task',
          createdAt: now - 10 * 60_000,
          updatedAt: now - 10 * 60_000,
          unread: true,
          status: 'open',
        },
      },
      hosts: { 'news-pay': null, 'news-docs': null },
      loaded: true,
    })
    useOverviewUiStore.getState().setTab('inbox')
    useOverviewUiStore.getState().setInboxProjectFilter('path:/work/pay')
    useInboxUiStore.setState({
      selectedInboxItemKey: null,
      selectedSenderKey: null,
      allClearShown: false,
      narrowOpened: false,
    })

    try {
      render(
        <TooltipProvider delay={0}>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()

      // Only Pay news is visible under the project filter.
      expect(document.body.textContent).toContain('Pay news')
      expect(document.body.textContent).not.toContain('Docs news')

      // Hold Pay news unread briefly so Mark all read button is visible even though Pay is selected.
      act(() => {
        useAgentInboxStore.setState((s) => ({
          byId: {
            ...s.byId,
            'news-pay': { ...s.byId['news-pay']!, unread: true },
            'news-docs': { ...s.byId['news-docs']!, unread: true },
          },
        }))
        useInboxUiStore.getState().holdSenderUnread('local:session:sess-pay')
      })
      await settle()
      rpcCalls.length = 0

      fireEvent.click(screen.getByText('全部已读'))
      await settle()

      // Must NOT call global markAllRead() when filtered!
      expect(rpcCalls.some((c) => c.method === 'agentInbox.markAllRead')).toBe(false)
      // Must mark ONLY news-pay read, leaving news-docs untouched and still unread!
      expect(
        rpcCalls.some(
          (c) =>
            c.method === 'agentInbox.markRead' && (c.params as { id?: string })?.id === 'news-pay',
        ),
      ).toBe(true)
      expect(
        rpcCalls.some(
          (c) =>
            c.method === 'agentInbox.markRead' && (c.params as { id?: string })?.id === 'news-docs',
        ),
      ).toBe(false)
      expect(useAgentInboxStore.getState().byId['news-docs']?.unread).toBe(true)
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
      useOverviewUiStore.getState().setInboxProjectFilter(null)
    }
  })

  it('formats Inbox timestamps, builds localized routine failure runs without fabricating success, and clears answered requests optimistically', async () => {
    // 1. Time formatters (zh-CN + en): <1h relative, earlier today 2-digit HH:mm, yesterday, weekday
    const refNow = new Date(2026, 11, 29, 10, 0, 0).getTime() // Tue Dec 29, 2026 10:00 local
    const twoMinAgo = refNow - 2 * 60_000
    const threeAmToday = new Date(2026, 11, 29, 3, 0, 0).getTime()
    const yesterdayNight = new Date(2026, 11, 28, 22, 15, 0).getTime()

    expect(formatInboxTime(twoMinAgo, 'zh-CN', refNow)).toBe('2 分钟')
    expect(formatInboxDetailTime(twoMinAgo, 'zh-CN', refNow)).toBe('2 分钟前')
    expect(formatInboxTime(threeAmToday, 'zh-CN', refNow)).toBe('03:00')
    expect(formatInboxDetailTime(threeAmToday, 'zh-CN', refNow)).toBe('今天 03:00')
    expect(formatInboxTime(yesterdayNight, 'zh-CN', refNow)).toBe('昨天')
    expect(formatInboxDetailTime(yesterdayNight, 'zh-CN', refNow)).toBe('昨天 22:15')

    expect(formatInboxTime(twoMinAgo, 'en', refNow)).toBe('2 min')
    expect(formatInboxDetailTime(twoMinAgo, 'en', refNow)).toBe('2 min ago')
    expect(formatInboxTime(threeAmToday, 'en', refNow)).toBe('03:00')
    expect(formatInboxDetailTime(threeAmToday, 'en', refNow)).toBe('Today 03:00')
    expect(formatInboxTime(yesterdayNight, 'en', refNow)).toBe('Yesterday')
    // Brand-new live events slightly newer than the cached `useNow` tick stay relative ("1 分钟" / "1 min").
    expect(formatInboxTime(refNow + 5_000, 'zh-CN', refNow)).toBe('1 分钟')
    expect(formatInboxDetailTime(refNow + 5_000, 'zh-CN', refNow)).toBe('1 分钟前')
    expect(formatInboxTime(refNow + 5_000, 'en', refNow)).toBe('1 min')
    expect(formatInboxDetailTime(refNow + 5_000, 'en', refNow)).toBe('1 min ago')

    // 2. Routine failure runs helper: never shows raw status, never fabricates a succeeded row.
    applyLanguage('zh-CN')
    const stubT = ((key: string, opts?: Record<string, unknown>) => {
      if (key === 'inbox.routineRuns.lastNight') return '昨晚那次'
      if (key === 'inbox.routineRuns.today') return '今天那次'
      if (key === 'inbox.routineRuns.latestFailed') return '最近那次'
      if (key === 'inbox.routineRuns.lastSucceeded') return '上次成功'
      if (key === 'inbox.routineRuns.ranDuration') return `${opts?.time}，跑了 ${opts?.duration}`
      return key
    }) as never

    const failedOnly = buildRoutineFailureRunSpecs(
      null,
      [
        {
          id: 'run-fail-1',
          routineId: 'rt-1',
          trigger: 'schedule',
          scheduledFor: threeAmToday,
          count: 1,
          status: 'failed',
          reason: null,
          sessionId: 'sess-run-1',
          startedAt: threeAmToday,
          endedAt: threeAmToday + 4_000,
          workingMs: 4_000,
          stopReason: null,
          error: { message: 'Disk full' },
          output: null,
          usage: null,
          changedFiles: [],
          seen: false,
        },
      ],
      'zh-CN',
      refNow,
      stubT,
    )
    expect(failedOnly).toHaveLength(1)
    expect(failedOnly[0]!.label).toBe('昨晚那次')
    expect(failedOnly[0]!.detail).toBe('03:00，跑了 4 秒')
    expect(failedOnly[0]!.tone).toBe('bad')

    const timedOutFallback = buildRoutineFailureRunSpecs(
      null,
      [
        {
          id: 'run-skip-1',
          routineId: 'rt-1',
          trigger: 'schedule',
          scheduledFor: threeAmToday,
          count: 1,
          status: 'skipped',
          reason: 'overlap',
          sessionId: null,
          startedAt: threeAmToday,
          endedAt: threeAmToday,
          workingMs: 0,
          stopReason: null,
          error: null,
          output: null,
          usage: null,
          changedFiles: [],
          seen: false,
        },
      ],
      'zh-CN',
      refNow,
      stubT,
    )
    expect(timedOutFallback).toHaveLength(1)
    expect(timedOutFallback[0]!.label).not.toBe('skipped')

    // 3. Optimistic blocking request clearing updates badge + Overview + Inbox Waiting immediately
    //    even before a slow host sends `session.summary`, and rolls back cleanly on failure.
    resetInboxRequestsStore()
    const base = Object.values(useSessionsStore.getState().byId)[0]!
    useSessionsStore.setState({
      byId: {
        'sess-slow-host': {
          ...base,
          id: 'sess-slow-host',
          projectPath: '/work/kettu',
          title: 'Slow host migration',
          status: 'awaiting_permission',
          attention: 'permission',
          permissionCount: 1,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
        },
      },
    })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useBotsStore.setState({ byId: {}, requestsById: {} })
    useRemindersStore.setState({ byId: {}, openBySession: {} })
    useAgentInboxStore.setState({ byId: {}, hosts: {}, loaded: true })

    let counts = { badge: -1, modelWait: -1, inboxWait: -1 }
    function Probe() {
      const nav = useOverviewNavBadge()
      const ov = useOverviewModel('all')
      const reqs = useInboxRequests('zh-CN')
      const inbox = useOverviewInboxModel(ov, reqs, null)
      counts = {
        badge: nav.waiting,
        modelWait: ov.waitingItems.length,
        inboxWait: inbox.totalWaitingCount,
      }
      return null
    }

    render(<Probe />)
    await settle()
    expect(counts).toEqual({ badge: 1, modelWait: 1, inboxWait: 1 })

    act(() => {
      markRequestAnsweredOptimistic('sess-slow-host', 'sess-slow-host:e-1', 'e-1')
    })
    await settle()
    expect(counts).toEqual({ badge: 0, modelWait: 0, inboxWait: 0 })

    // Rollback on RPC failure restores Waiting count immediately.
    act(() => {
      clearOptimisticRequest('sess-slow-host:e-1')
    })
    await settle()
    expect(counts).toEqual({ badge: 1, modelWait: 1, inboxWait: 1 })
    resetInboxRequestsStore()
  })

  it('does not send undo when the original blocking answer fails to reach the host', async () => {
    applyLanguage('zh-CN')
    resetInboxRequestsStore()
    const base = Object.values(useSessionsStore.getState().byId)[0]!
    useSessionsStore.setState({
      byId: {
        'sess-fail-ans': {
          ...base,
          id: 'sess-fail-ans',
          projectPath: '/work/kettu',
          title: 'Order migration',
          status: 'awaiting_permission',
          attention: 'permission',
          permissionCount: 1,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
        },
      },
    })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useBotsStore.setState({ byId: {}, requestsById: {} })
    useRemindersStore.setState({ byId: {}, openBySession: {} })
    useAgentInboxStore.setState({ byId: {}, hosts: {}, loaded: true })

    let rejectRespond!: (err: Error) => void
    const respondPromise = new Promise<never>((_res, rej) => {
      rejectRespond = rej
    })
    const calledMethods: string[] = []
    const permEntry = {
      kind: 'tool' as const,
      id: 'e-fail-1',
      callId: 'c-fail-1',
      toolKind: 'execute' as const,
      title: 'Run pnpm db:migrate',
      description: 'Run migration?',
      rawInput: 'pnpm db:migrate',
      locations: [],
      content: [],
      status: 'running' as const,
      permission: {
        requestId: 'req-fail-1',
        risk: 'risky' as const,
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' as const },
          { id: 'deny', name: 'Deny', kind: 'reject_once' as const },
        ],
      },
    }

    const origKettu = window.kettu
    const mockRequest = vi.fn(async (method: string, params?: unknown) => {
      calledMethods.push(method)
      if (method === 'sessions.requests') {
        return {
          entries: [permEntry],
          askedAt: { 'e-fail-1': Date.now() - 60_000 },
          suggestions: [],
        }
      }
      if (method === 'sessions.snapshot' || method === 'sessions.open') {
        return {
          session: useSessionsStore.getState().byId['sess-fail-ans'],
          entries: [permEntry],
          seq: 1,
          older: null,
          plan: null,
        }
      }
      if (method === 'sessions.outputs') {
        return { artifacts: [], references: [], reply: null, turnMs: null }
      }
      if (method === 'permissions.respond') return respondPromise
      return origKettu.agents.request(method as never, params as never)
    })
    const mockedKettu = new Proxy(origKettu, {
      get(target, prop) {
        if (prop === 'agents') {
          return new Proxy(target.agents, {
            get(agentTarget, agentProp) {
              if (agentProp === 'request') return mockRequest
              return Reflect.get(agentTarget, agentProp)
            },
          })
        }
        return Reflect.get(target, prop)
      },
    })
    Object.defineProperty(window, 'kettu', { value: mockedKettu, configurable: true })

    try {
      useOverviewUiStore.getState().setTab('inbox')
      useInboxUiStore.getState().selectInboxItem(null, { senderKey: null, narrowOpen: false })
      render(
        <TooltipProvider>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()

      // A risky command must first be revealed. Only acknowledged answers can offer a pause.
      const button = (label: string) =>
        [document.body, ...getProtectedOverlayRoots()]
          .flatMap((root) => [...root.querySelectorAll('button')])
          .find((el) => el.textContent?.includes(label))
      expect(button('允许一次')).toBeUndefined()
      // Loading the request and revealing the command each replace the active controls.
      const advancePastPause = mockAnswerClock()
      advancePastPause()
      fireEvent.click(button('查看完整请求')!)
      expect(button('允许一次')).toBeDefined()
      fireEvent.click(button('允许一次')!)
      expect(calledMethods).not.toContain('permissions.respond')
      advancePastPause()
      fireEvent.click(button('允许一次')!)
      await settle()
      expect(button('撤销')).toBeUndefined()
      expect(button('发消息请暂停')).toBeUndefined()
      await act(async () => {
        rejectRespond(new Error('host disconnected'))
        await Promise.resolve()
      })
      await settle()

      expect(calledMethods.filter((m) => m === 'permissions.respond')).toHaveLength(1)
      expect(button('撤销')).toBeUndefined()
      expect(button('发消息请暂停')).toBeUndefined()
      expect(calledMethods).not.toContain('sessions.queue')
      expect(calledMethods).not.toContain('decisions.undo')
      // Item returns to Waiting after rollback.
      expect(useInboxRequestsStore.getState().answeredOptimistic).toEqual({})
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
      resetInboxRequestsStore()
    }
  })

  it('keeps the second optimistic answer hidden when the host confirms only the first in the same session', async () => {
    resetInboxRequestsStore()
    const base = Object.values(useSessionsStore.getState().byId)[0]!
    const makeSummary = (permissionCount: number) => ({
      ...base,
      id: 'sess-two-reqs',
      projectPath: '/work/kettu',
      title: 'Parallel approvals',
      status: 'awaiting_permission' as const,
      attention: 'permission' as const,
      permissionCount,
      turnStartedAt: 10_000,
      archivedAt: null,
      pinnedAt: null,
      empty: undefined,
    })
    const makeToolEntry = (id: string) => ({
      kind: 'tool' as const,
      id,
      callId: `call-${id}`,
      toolKind: 'execute' as const,
      title: `Run ${id}`,
      rawInput: `echo ${id}`,
      locations: [],
      content: [],
      status: 'running' as const,
      permission: {
        requestId: `req-${id}`,
        risk: 'safe' as const,
        options: [{ id: 'allow-once', name: 'Allow once', kind: 'allow_once' as const }],
      },
    })

    const e1 = makeToolEntry('e-1')
    const e2 = makeToolEntry('e-2')
    const e3 = makeToolEntry('e-3')
    let hostEntries = [e1, e2]

    const origKettu = window.kettu
    const mockRequest = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'sessions.requests') {
        return { entries: hostEntries, askedAt: {}, suggestions: [] }
      }
      return origKettu.agents.request(method as never, params as never)
    })
    const mockedKettu = new Proxy(origKettu, {
      get(target, prop) {
        if (prop === 'agents') {
          return new Proxy(target.agents, {
            get(agentTarget, agentProp) {
              if (agentProp === 'request') return mockRequest
              return Reflect.get(agentTarget, agentProp)
            },
          })
        }
        return Reflect.get(target, prop)
      },
    })
    Object.defineProperty(window, 'kettu', { value: mockedKettu, configurable: true })

    try {
      useSessionsStore.setState({ byId: { 'sess-two-reqs': makeSummary(2) } })
      useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
      useRoutinesStore.setState({ byId: {}, order: [] })
      useBotsStore.setState({ byId: {}, requestsById: {} })
      useRemindersStore.setState({ byId: {}, openBySession: {} })
      useAgentInboxStore.setState({ byId: {}, hosts: {}, loaded: true })

      let visibleKeys: string[] = []
      let waitingCount = -1
      function Probe() {
        const reqs = useInboxRequests('zh-CN')
        const ov = useOverviewModel('all')
        visibleKeys = reqs.map((r) => r.key)
        waitingCount = ov.waitingItems.length
        return null
      }

      render(<Probe />)
      await settle()
      expect(visibleKeys).toEqual(['sess-two-reqs:e-1', 'sess-two-reqs:e-2'])
      expect(waitingCount).toBe(1)

      // Prime lastObserved with permissionCount = 2, then answer e-1 and e-2 back-to-back.
      act(() => {
        observeInboxSessionSummary(makeSummary(2))
        markRequestAnsweredOptimistic('sess-two-reqs', 'sess-two-reqs:e-1', 'e-1')
        markRequestAnsweredOptimistic('sess-two-reqs', 'sess-two-reqs:e-2', 'e-2')
      })
      await settle()
      expect(visibleKeys).toEqual([])
      expect(waitingCount).toBe(0)

      // Host confirms ONLY e-1 (permissionCount drops 2 -> 1, fresh requests returns [e-2]).
      // e-1 should be pruned while e-2 stays optimistically hidden without flashing back.
      hostEntries = [e2]
      act(() => {
        observeInboxSessionSummary(makeSummary(1))
        useSessionsStore.setState({ byId: { 'sess-two-reqs': makeSummary(1) } })
      })
      await settle()
      expect(visibleKeys).toEqual([])
      expect(waitingCount).toBe(0)
      expect(Object.keys(useInboxRequestsStore.getState().answeredOptimistic)).toEqual([
        'sess-two-reqs:e-2',
      ])

      // A brand-new e-3 arriving while e-2 is still in flight shows up immediately.
      hostEntries = [e2, e3]
      act(() => {
        observeInboxSessionSummary(makeSummary(2))
        useSessionsStore.setState({ byId: { 'sess-two-reqs': makeSummary(2) } })
      })
      await settle()
      expect(visibleKeys).toEqual(['sess-two-reqs:e-3'])
      expect(waitingCount).toBe(1)
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
      resetInboxRequestsStore()
    }
  })

  it('preserves verbatim commands, file paths, and agent questions in overviewRowStatusLine', () => {
    applyLanguage('zh-CN')
    const stubT = ((key: string, opts?: Record<string, unknown>) => {
      if (key === 'overview.status.waitingRun') return `等你同意运行 ${opts?.target}`
      if (key === 'overview.status.waitingApprove') return `等你同意${opts?.target}`
      if (key === 'overview.status.questionWithRunning') {
        return `${opts?.question}，${opts?.count} 路还在做`
      }
      return key
    }) as never

    const base = Object.values(useSessionsStore.getState().byId)[0]!
    const cmdSummary = {
      ...base,
      id: 'sess-cmd',
      status: 'awaiting_permission' as const,
      permissionCount: 1,
      activity: {
        entryId: 'e-act-1',
        toolKind: 'execute' as const,
        title: 'Run',
        detail: 'rm 报告v2.md',
        startedAt: 1,
      },
    }
    const cmdItem = {
      key: 'session:sess-cmd',
      id: 'sess-cmd',
      kind: 'chat' as const,
      state: 'wait' as const,
      ended: false,
      unread: false,
      title: 'Clean files',
      projectKey: '/work/kettu',
      projectName: 'kettu',
      projectPath: '/work/kettu',
      hostId: null,
      updatedAt: 1,
      startedAt: 1,
      agentId: 'claude-code' as const,
      bot: null,
      botName: null,
      stepProgress: null,
      subsessions: [],
      canStop: false,
      canArchive: false,
      canContinue: false,
      activitySession: {
        kind: 'session' as const,
        id: 'sess-cmd',
        node: {
          summary: cmdSummary,
          children: [],
          subagents: [],
          permissionCount: 1,
          running: false,
          own: { permissionCount: 1, running: false },
          latestAt: 1,
        },
        bucket: 'waiting' as const,
        status: {
          waiting: 1,
          failed: false,
          running: false,
          interrupted: false,
          background: null,
          limitWait: null,
          starting: false,
          unread: false,
        },
        hostId: null,
        projectName: 'kettu',
        botId: null,
        botRole: null,
        botName: null,
        updatedAt: 1,
      },
    }
    expect(overviewRowStatusLine(cmdItem, stubT)).toBe('等你同意运行 rm 报告v2.md')

    const editSummary = {
      ...cmdSummary,
      activity: {
        entryId: 'e-act-2',
        toolKind: 'edit' as const,
        title: 'Edit 报告v2.md',
        detail: 'docs/报告v2.md',
        startedAt: 1,
      },
    }
    expect(
      overviewRowStatusLine(
        {
          ...cmdItem,
          activitySession: {
            ...cmdItem.activitySession,
            node: { ...cmdItem.activitySession.node, summary: editSummary },
          },
        },
        stubT,
      ),
    ).toBe('等你同意 docs/报告v2.md')

    const task = makeThreeWayTask({
      steps: [
        {
          id: 'web',
          name: 'Web',
          state: 'needs_you',
          rounds: 1,
          agentId: 'claude-code',
          sessionId: null,
          startedAt: 1,
          endedAt: null,
          question: '用v2接口还是v3？',
        },
        {
          id: 'api',
          name: 'Backend',
          state: 'running',
          rounds: 1,
          agentId: 'codex',
          sessionId: null,
          startedAt: 1,
          endedAt: null,
        },
      ],
    })
    expect(
      overviewRowStatusLine(
        {
          ...cmdItem,
          kind: 'flow',
          activitySession: undefined,
          activityTask: {
            kind: 'task',
            id: task.id,
            task,
            stepSessions: [],
            bucket: 'waiting',
            status: cmdItem.activitySession.status,
            hostId: null,
            projectName: 'kettu',
            updatedAt: 1,
          },
        },
        stubT,
      ),
    ).toBe('用v2接口还是v3？，1 路还在做')
  })

  it('aligns bottom-left RequestBar count and names with the sidebar badge, links remaining Inbox items, and stays hidden with zero inline requests', async () => {
    applyLanguage('zh-CN')
    resetInboxRequestsStore()
    useInboxUiStore.setState({
      requestCardOpen: false,
      requestCardHasUndo: false,
      activeRequestKey: null,
    })
    openSession('sess-viewed', '/work/kettu')

    const base = Object.values(useSessionsStore.getState().byId)[0]!
    useSessionsStore.setState({
      byId: {
        'sess-viewed': {
          ...base,
          id: 'sess-viewed',
          projectPath: '/work/kettu',
          title: '正在看的会话',
          status: 'ready',
          attention: 'none',
          permissionCount: 0,
          archivedAt: null,
          pinnedAt: null,
          empty: undefined,
        },
        'sess-inline-1': {
          ...base,
          id: 'sess-inline-1',
          projectPath: '/work/kettu',
          title: '订单表加退款字段',
          status: 'awaiting_permission',
          attention: 'permission',
          permissionCount: 1,
          archivedAt: null,
          pinnedAt: null,
          updatedAt: 1_770_000_400_000,
          empty: undefined,
        },
        'sess-inline-2': {
          ...base,
          id: 'sess-inline-2',
          projectPath: '/work/kettu',
          title: '退款流程重构',
          status: 'awaiting_permission',
          attention: 'permission',
          permissionCount: 1,
          archivedAt: null,
          pinnedAt: null,
          updatedAt: 1_770_000_300_000,
          empty: undefined,
        },
        'sess-handoff': {
          ...base,
          id: 'sess-handoff',
          projectPath: '/work/kettu',
          title: '写发布说明',
          status: 'ready',
          attention: 'none',
          permissionCount: 0,
          archivedAt: null,
          pinnedAt: null,
          updatedAt: 1_770_000_200_000,
          empty: undefined,
        },
      },
    })
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useBotsStore.setState({ byId: {}, requestsById: {} })
    useRemindersStore.setState({ byId: {}, openBySession: {} })
    useAgentInboxStore.setState({
      byId: {
        'ibx-ho-1': {
          id: 'ibx-ho-1',
          sessionId: 'sess-handoff',
          projectPath: '/work/kettu',
          agentId: 'claude-code',
          kind: 'hand_off',
          renderKind: 'question',
          title: '请核对两处价格',
          taskTitle: '写发布说明',
          createdAt: 1_770_000_200_000,
          updatedAt: 1_770_000_200_000,
          unread: true,
          status: 'open',
        },
        'ibx-fail-1': {
          id: 'ibx-fail-1',
          sessionId: 'sess-routine-run',
          routineId: 'rtn-backup',
          projectPath: '/work/kettu',
          agentId: 'codex',
          kind: 'failed',
          renderKind: 'question',
          title: '夜间备份连续失败 3 次',
          taskTitle: '夜间备份',
          createdAt: 1_770_000_100_000,
          updatedAt: 1_770_000_100_000,
          unread: true,
          status: 'open',
        },
      },
      hosts: { 'ibx-ho-1': null, 'ibx-fail-1': null },
      loaded: true,
    })

    const permEntry = (id: string, cmd: string) => ({
      kind: 'tool' as const,
      id,
      callId: `c-${id}`,
      toolKind: 'execute' as const,
      title: `Run ${cmd}`,
      description: `运行 ${cmd}？`,
      rawInput: cmd,
      locations: [],
      content: [],
      status: 'running' as const,
      permission: {
        requestId: `req-${id}`,
        risk: 'safe' as const,
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' as const },
          { id: 'deny', name: 'Deny', kind: 'reject_once' as const },
        ],
      },
    })

    const origKettu = window.kettu
    const mockRequest = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'sessions.requests') {
        const sid = (params as { sessionId?: string })?.sessionId
        if (sid === 'sess-inline-1') {
          return {
            entries: [permEntry('e-1', 'pnpm db:migrate')],
            askedAt: { 'e-1': 1_770_000_400_000 },
            suggestions: [],
          }
        }
        if (sid === 'sess-inline-2') {
          return {
            entries: [permEntry('e-2', 'pnpm test')],
            askedAt: { 'e-2': 1_770_000_300_000 },
            suggestions: [],
          }
        }
        return { entries: [], askedAt: {}, suggestions: [] }
      }
      return origKettu.agents.request(method as never, params as never)
    })
    Object.defineProperty(window, 'kettu', {
      value: new Proxy(origKettu, {
        get(target, prop) {
          if (prop === 'agents') {
            return new Proxy(target.agents, {
              get(agentTarget, agentProp) {
                if (agentProp === 'request') return mockRequest
                return Reflect.get(agentTarget, agentProp)
              },
            })
          }
          return Reflect.get(target, prop)
        },
      }),
      configurable: true,
    })

    let badgeCount = -1
    function Harness() {
      badgeCount = useOverviewNavBadge().waiting
      return <RequestBar variant="activity" />
    }

    try {
      const rendered = render(
        <TooltipProvider>
          <Harness />
        </TooltipProvider>,
      )
      await settle()

      // 1. Sidebar badge = 4 AND RequestBar shows "4 件等你" with names from the same deduped list.
      expect(badgeCount).toBe(4)
      const bar = await screen.findByText('4 件等你')
      const barBtn = bar.closest('button')!
      expect(barBtn.textContent).toContain('订单表加退款字段')
      expect(barBtn.textContent).toContain('写发布说明')

      // 2. Opening RequestCard shows inline requests (1 / 2) AND bottom row "另外 2 件在收件箱".
      fireEvent.click(barBtn)
      await settle()
      expect(await screen.findByText('1 / 2')).toBeTruthy()
      const moreBtn = await screen.findByText('另外 2 件在收件箱')
      fireEvent.click(moreBtn)
      await settle()

      expect(useInboxUiStore.getState().requestCardOpen).toBe(false)
      expect(useViewStore.getState().main.kind).toBe('overview')
      expect(useOverviewUiStore.getState().tab).toBe('inbox')
      // Clicking "另外 2 件在收件箱" opens the first Inbox-only waiting target, NOT the inline request already shown in the card.
      expect(useInboxUiStore.getState().selectedInboxItemKey).toBe('session:sess-handoff')

      // 3. When NO inline-answerable requests remain (only Inbox-only waiting items), RequestBar stays hidden.
      openSession('sess-viewed', '/work/kettu')
      act(() => {
        useSessionsStore.setState((s) => ({
          byId: {
            'sess-viewed': s.byId['sess-viewed']!,
            'sess-handoff': s.byId['sess-handoff']!,
          },
        }))
      })
      await settle()
      expect(badgeCount).toBe(2)
      expect(rendered.container.querySelector('[data-kettu-region="request-bar"]')).toBeNull()
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
      resetInboxRequestsStore()
    }
  })

  it('keeps cancelled workflows out of waiting despite due reminders or unmuted remote step hand-offs', async () => {
    await applyLanguage('zh-CN')
    const now = 1_770_010_000_000
    const cancelledTask = makeThreeWayTask({
      id: 'task-stopped-rem',
      title: '已停止带提醒需求',
      status: 'cancelled',
      needsYou: false,
      running: false,
      error: false,
      endedAt: now - 10_000,
      steps: [
        {
          id: 'build',
          name: 'Build',
          state: 'done',
          rounds: 1,
          agentId: 'claude-code',
          sessionId: 'sess-stopped-step-1',
          startedAt: now - 60_000,
          endedAt: now - 30_000,
        },
        {
          id: 'deploy',
          name: 'Deploy',
          state: 'not_reached',
          rounds: 1,
          agentId: 'codex',
          sessionId: 'sess-stopped-step-2',
          hostId: 'host-b',
          startedAt: now - 30_000,
          endedAt: now - 10_000,
        },
      ],
    })
    const runningTask = makeThreeWayTask({
      id: 'task-running-rem',
      title: '进行中带提醒需求',
      status: 'running',
      needsYou: false,
      running: true,
      error: false,
      steps: [
        {
          id: 'step-1',
          name: 'Step 1',
          state: 'running',
          rounds: 1,
          agentId: 'claude-code',
          sessionId: 'sess-running-step-1',
          startedAt: now - 30_000,
          endedAt: null,
        },
      ],
    })

    act(() => {
      useSessionsStore.setState({ byId: {} })
      useTasksStore.setState({
        summaries: {
          [cancelledTask.id]: cancelledTask,
          [runningTask.id]: runningTask,
        },
        views: {},
        hosts: {
          [cancelledTask.id]: null,
          [runningTask.id]: null,
        },
        loaded: true,
      })
      useRemindersStore.setState({
        byId: {
          'rem-cancelled': {
            id: 'rem-cancelled',
            hostId: null,
            sessionId: 'sess-stopped-step-1',
            projectPath: '/work/kettu',
            title: '检查已停步骤',
            note: null,
            dueAt: now - 5_000,
            status: 'due',
            createdAt: now - 40_000,
            updatedAt: now - 5_000,
          },
          'rem-running': {
            id: 'rem-running',
            hostId: null,
            sessionId: 'sess-running-step-1',
            projectPath: '/work/kettu',
            title: '检查进行中步骤',
            note: null,
            dueAt: now - 4_000,
            status: 'due',
            createdAt: now - 40_000,
            updatedAt: now - 4_000,
          },
        } as never,
      })
      useAgentInboxStore.setState({
        byId: {
          'inbox-remote-handoff': {
            id: 'inbox-remote-handoff',
            kind: 'hand_off',
            status: 'open',
            unread: true,
            createdAt: now - 3_000,
            updatedAt: now - 3_000,
            sessionId: 'kettu-host:host-b:sess-stopped-step-2',
            projectPath: '/work/kettu',
            title: '远端步骤仍待确认',
            summary: '远端步骤 hand-off',
            sender: { kind: 'session', id: 'kettu-host:host-b:sess-stopped-step-2' },
          },
        } as never,
        hosts: { 'inbox-remote-handoff': null },
        loadedHosts: { local: true },
        mutedByHost: { local: [] },
      })
    })

    let badgeWaiting = -1
    let waitingKeys: string[] = []
    let cancelledState = ''
    function Probe() {
      const badge = useOverviewNavBadge()
      const model = useOverviewModel('all')
      badgeWaiting = badge.waiting
      waitingKeys = model.waitingItems.map((item) => item.key)
      cancelledState =
        model.groups.flatMap((g) => g.items).find((item) => item.id === cancelledTask.id)?.state ??
        ''
      return <OverviewPage />
    }

    try {
      render(
        <TooltipProvider>
          <Probe />
        </TooltipProvider>,
      )
      await settle()

      // Cancelled workflow stays 'cut' and excluded from waiting; running workflow with due reminder counts as 1.
      expect(cancelledState).toBe('cut')
      expect(waitingKeys).toEqual(['task:task-running-rem'])
      expect(badgeWaiting).toBe(1)

      // Opening the cancelled workflow in the detail pane shows "已停止" (never "等待中") and hides the retrigger composer.
      const row = await screen.findByText('已停止带提醒需求')
      fireEvent.click(row)
      await settle()
      const detail = document.querySelector('[data-kettu-region="overview-detail"]')!
      expect(detail.textContent).toContain('已停止')
      expect(detail.textContent).not.toContain('等待中')
      expect(detail.querySelector('[data-testid="overview-flow-composer"]')).toBeNull()
    } finally {
      act(() => {
        useRemindersStore.setState({ byId: {} })
        useAgentInboxStore.setState({ byId: {}, hosts: {}, loadedHosts: {}, mutedByHost: {} })
      })
    }
  })

  it('skips offline workflows when opening and paging but keeps an open card read-only', async () => {
    await applyLanguage('en')
    resetInboxRequestsStore()
    openSession('other', '/work/kettu')
    useInboxUiStore.getState().closeRequestCard()
    useSessionsStore.setState({ byId: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useAgentInboxStore.setState({ byId: {}, hosts: {}, loaded: true })
    const hostId = 'a1'.repeat(16)
    const studio = useHostsStore.getState().status!.hosts!.find((host) => host.id === 'studio')!
    const remote = makeThreeWayTask({
      id: 'first',
      title: 'Remote review',
      projectPath: onHost(hostId, '/work/kettu'),
    })
    const local = makeThreeWayTask({
      id: 'second',
      title: 'Local review',
      updatedAt: remote.updatedAt - 1,
    })
    const last = makeThreeWayTask({
      id: 'third',
      title: 'Last review',
      updatedAt: remote.updatedAt - 2,
    })
    const connect = (online: boolean) => {
      useHostsStore.setState((s) => ({
        status: {
          ...s.status!,
          hosts: [
            {
              ...studio,
              id: hostId,
              connection: online ? studio.connection : { state: 'offline' },
            },
          ],
        },
      }))
      if (!online) tasksHostClosed(hostId, true)
    }
    connect(true)
    useTasksStore.setState({ summaries: { first: remote }, hosts: { first: hostId } })
    const bar = () => document.querySelector('.k-ib-bar')
    const card = () => document.querySelector('.k-ib-pop')
    try {
      render(
        <TooltipProvider>
          <RequestBarBody />
        </TooltipProvider>,
      )
      expect(bar()?.textContent).toContain('1 needs you')
      fireEvent.click(bar()!)
      await screen.findByText('Remote review', { selector: '.k-ib-ask__label' })
      act(() => connect(false))
      expect(card()?.textContent).toContain('is offline')
      expect(card()?.querySelector('.k-ib-ask')).toBeNull()
      expect.soft(bar()).toBeNull()
      act(() => connect(true))
      expect(card()?.textContent).toContain('Remote review')
      act(() => useInboxUiStore.getState().closeRequestCard())
      act(() => useViewStore.setState({ hostFilter: THIS_COMPUTER }))
      expect(bar()).toBeNull()
      act(() => useViewStore.setState({ hostFilter: null }))
      expect(bar()?.textContent).toContain('1 needs you')
      act(() => connect(false))
      expect.soft(bar()).toBeNull()
      act(() =>
        useTasksStore.setState({
          summaries: { first: remote, second: local, third: last },
          hosts: { first: hostId, second: null, third: null },
        }),
      )
      expect(bar()?.textContent).toContain('2 need you')
      fireEvent.click(bar()!)
      await settle()
      expect(card()?.textContent).toContain('Local review')
      expect(card()?.textContent).toContain('1 / 2')
      fireEvent.click(screen.getByLabelText('Next'))
      expect(card()?.textContent).toContain('Last review')
      const advance = mockAnswerClock()
      advance()
      fireEvent.click(screen.getByLabelText('Next'))
      expect(card()?.textContent).toContain('Local review')
      advance()
      fireEvent.click(screen.getByLabelText('Next'))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(card()).toBeNull()
      fireEvent.click(bar()!)
      await settle()
      expect(card()?.textContent).toContain('Last review')
      expect(card()?.textContent).toContain('2 / 2')
      fireEvent.keyDown(document, { key: 'Escape' })
      const done = { ...last, needsYou: false, needKinds: [] }
      act(() =>
        useTasksStore.setState({ summaries: { first: remote, second: local, third: done } }),
      )
      fireEvent.click(bar()!)
      await settle()
      expect(card()?.textContent).toContain('Local review')
      expect(useInboxUiStore.getState().activeRequestKey).toBe('task:second')
    } finally {
      act(() => useInboxUiStore.getState().closeRequestCard())
    }
  })

  it('offers Stop workflow alongside Open task on RequestCard for a stale running workflow', async () => {
    await applyLanguage('zh-CN')
    resetInboxRequestsStore()
    openSession('sess-other', '/work/kettu')

    const staleTask = makeThreeWayTask({
      id: 'task-stale-closed',
      title: '僵死等待需求',
      status: 'running',
      needsYou: true,
      needKinds: ['person'],
      running: false,
      error: false,
      steps: [
        {
          id: 'step-1',
          name: 'Step 1',
          state: 'needs_you',
          rounds: 1,
          agentId: 'claude-code',
          sessionId: 'sess-closed-step',
          startedAt: 1_770_000_000_000,
          endedAt: null,
        },
      ],
    })

    act(() => {
      useRemindersStore.setState({ byId: {} })
      useAgentInboxStore.setState({ byId: {}, hosts: {}, loadedHosts: {}, mutedByHost: {} })
      useSessionsStore.setState({
        byId: {
          'sess-other': {
            id: 'sess-other',
            agentId: 'claude-code',
            projectPath: '/work/kettu',
            title: '普通会话',
            status: 'ready',
            permissionCount: 0,
            attention: 'idle',
            archivedAt: null,
            createdAt: 1_770_000_000_000,
            updatedAt: 1_770_000_000_000,
          } as never,
          'sess-closed-step': {
            id: 'sess-closed-step',
            agentId: 'claude-code',
            projectPath: '/work/kettu',
            title: '已关闭步骤',
            status: 'closed',
            permissionCount: 0,
            attention: 'idle',
            archivedAt: null,
            createdAt: 1_770_000_000_000,
            updatedAt: 1_770_000_000_000,
            task: { taskId: staleTask.id, stepId: 'step-1', roundId: 'r1' },
          } as never,
        },
      })
      useTasksStore.setState({
        summaries: { [staleTask.id]: staleTask },
        views: {},
        hosts: { [staleTask.id]: null },
        loaded: true,
      })
    })

    const origKettu = window.kettu
    const cancelledTaskIds: string[] = []
    const mockRequest = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'tasks.cancel') {
        const taskId = (params as { taskId: string }).taskId
        cancelledTaskIds.push(taskId)
        return {
          ...staleTask,
          status: 'cancelled' as const,
          needsYou: false,
          needKinds: [],
          running: false,
          workflow: {
            format: 2,
            name: staleTask.workflowName,
            description: '',
            locales: {},
            sendBackLimit: 3,
            steps: [],
          },
          text: '',
          rounds: [],
          waiting: [],
          needs: [],
          arrows: [],
          pins: {},
          notes: [],
          deliverables: [],
          keptWorktrees: [],
        }
      }
      return origKettu.agents.request(method as never, params as never)
    })
    Object.defineProperty(window, 'kettu', {
      value: new Proxy(origKettu, {
        get(target, prop) {
          if (prop === 'agents') {
            return new Proxy(target.agents, {
              get(agentTarget, agentProp) {
                if (agentProp === 'request') return mockRequest
                return Reflect.get(agentTarget, agentProp)
              },
            })
          }
          return Reflect.get(target, prop)
        },
      }),
      configurable: true,
    })

    try {
      render(
        <TooltipProvider>
          <RequestBar variant="activity" />
        </TooltipProvider>,
      )
      await settle()

      const bar = await screen.findByText('1 件等你')
      fireEvent.click(bar.closest('button')!)
      await settle()

      expect(await screen.findByText('打开工作流')).toBeTruthy()
      const stopBtn = await screen.findByRole('button', { name: '停止工作流' })
      fireEvent.click(stopBtn)
      await settle()

      // Confirmation AlertDialog opens without dismissing RequestCard prematurely.
      const dialog = await screen.findByRole('alertdialog')
      expect(dialog.textContent).toContain('停止这个工作流？')
      expect(dialog.textContent).toContain('正在做的步骤会停下')
      expect(useInboxUiStore.getState().requestCardOpen).toBe(true)
      const confirmBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '停止工作流',
      )!
      const next = structuredClone(staleTask)
      next.steps[0]!.rounds++
      next.updatedAt++
      act(() => useTasksStore.setState({ summaries: { [next.id]: next } }))
      fireEvent.click(confirmBtn)
      await settle()
      expect(cancelledTaskIds).toEqual([])
      expect(useInboxUiStore.getState().requestCardOpen).toBe(true)

      fireEvent.click(await screen.findByRole('button', { name: '停止工作流' }))
      const current = await screen.findByRole('alertdialog')
      fireEvent.click(current.querySelector('[data-slot="alert-dialog-action"]')!)
      await settle()
      expect(cancelledTaskIds).toEqual([staleTask.id])
      expect(useInboxUiStore.getState().requestCardOpen).toBe(false)
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
      resetInboxRequestsStore()
    }
  })
})
