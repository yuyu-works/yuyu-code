import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionKey } from '@shared/session-keys'
import type { TaskView } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { allPanes } from '@renderer/features/split/layout'
import * as rpc from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage, currentLocale } from '@renderer/lib/i18n'
import { useHostsStore } from '@renderer/stores/hosts'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const initialLocale = currentLocale()

beforeEach(async () => {
  await applyLanguage('zh-CN')
  seedStores()
  useOverviewUiStore.getState().resetForTests()
  openOverview()
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  useTasksStore.setState(useTasksStore.getInitialState())
  useOverviewUiStore.getState().resetForTests()
  await applyLanguage(initialLocale)
})

async function showOverview() {
  render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
}

it('announces a running session without a plan using a neutral icon', async () => {
  await showOverview()
  const lead = document.querySelector('[data-overview-row="session:running"] .k-ov-lead')!
  expect(lead.querySelector('[role="img"][aria-label="正在运行"] svg')).toBeTruthy()
  expect(lead.querySelector('.k-ov-dot, [data-turn-dots]')).toBeNull()
  await act(() => applyLanguage('en'))
  expect(lead.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Running')
})

it('keeps the failure explanation separate from the translated recent run statuses', async () => {
  const routine = useRoutinesStore.getState().byId['r-000000000001']!
  const failed = { ...routine.lastRun!, status: 'failed' as const, error: { message: 'HTTP 502' } }
  useRoutinesStore.setState({
    byId: { [routine.id]: { ...routine, lastRun: failed } },
    order: [routine.id],
  })
  await showOverview()
  const runs = [
    { ...failed, session: null },
    { ...failed, session: null, id: 'timeout', status: 'timed_out' as const },
  ]
  vi.spyOn(rpc, 'host').mockResolvedValue({ runs, older: null })
  fireEvent.click(document.querySelector(`[data-overview-row="routine:${routine.id}"]`)!)
  await settle()
  expect(document.querySelector('.k-ov-error-note')?.textContent).toBe('HTTP 502')
  expect(document.querySelector('.k-ov-runs [data-s="failed"]')?.textContent).toBe('没跑成')
  expect(document.querySelector('.k-ov-runs [data-s="timed_out"]')?.textContent).toBe('已超时')
  await act(() => applyLanguage('en'))
  expect(document.querySelector('.k-ov-runs [data-s="failed"]')?.textContent).toBe('Failed')
})

async function showWorkflow() {
  const now = Date.now()
  const steps: TaskView['steps'] = ['Prepare', 'Verify the checkout API'].map((name, i) => ({
    id: String(i),
    name,
    state: i ? 'running' : 'done',
    hostId: i ? 'studio' : null,
    rounds: 1,
    agentId: 'codex',
    sessionId: null,
    startedAt: now,
    endedAt: i ? null : now,
  }))
  const view: TaskView = {
    id: 'checkout',
    title: 'Verify checkout',
    text: 'Verify checkout',
    projectPath: '/Users/me/code/app',
    workflowId: 'checks',
    workflowName: 'Checks',
    workflowHash: 'hash',
    workflow: {
      format: 2,
      name: 'Checks',
      description: '',
      locales: {},
      sendBackLimit: 3,
      steps: steps.map(({ id, name }) => ({
        id,
        name,
        prompt: name,
        by: 'agent',
        handIn: 'note',
        youReview: false,
        outcomes: [],
        hint: null,
        reviewOf: [],
        tools: { mcp: [], skills: [] },
      })),
    },
    steps,
    status: 'running',
    end: null,
    at: 2,
    needsYou: false,
    error: false,
    running: true,
    branch: null,
    worktreePath: null,
    agents: ['codex'],
    pinnedAt: null,
    archivedAt: null,
    unread: false,
    createdAt: now,
    updatedAt: now,
    from: null,
    pins: {},
    notes: [],
    rounds: [],
    waiting: [],
    arrows: [],
    needs: [],
  }
  useTasksStore.setState({
    summaries: { [view.id]: view },
    views: { [view.id]: view },
    hosts: { [view.id]: null },
  })
  await showOverview()
  fireEvent.click(document.querySelector(`[data-overview-row="task:${view.id}"] .k-ov-l1`)!)
  await settle()
}

it('keeps the selected step in the accessible name and the complete draft in the tooltip', async () => {
  await showWorkflow()
  const input = document.querySelector<HTMLInputElement>(
    '[data-testid="overview-flow-composer"] input',
  )!
  expect(input.placeholder).toBe('补充重跑要求…')
  expect(input.getAttribute('aria-label')).toContain('Verify the checkout API')
  const instructions = 'Check the expired coupon first, then try a refund.'
  fireEvent.change(input, { target: { value: instructions } })
  expect(input.title).toBe(instructions)
})

it('distinguishes the workflow owner from the selected remote step', async () => {
  await showWorkflow()
  expect(screen.getByText('工作流所在电脑').nextElementSibling?.textContent).toContain('app')
  expect(screen.getByText('步骤所在电脑').nextElementSibling?.textContent).toBe('Studio')
  const local = [...document.querySelectorAll('.k-ov-flow-detail button.k-ov-node')].find((node) =>
    node.textContent?.includes('Prepare'),
  )
  fireEvent.click(local!)
  await settle()
  expect(screen.queryByText('步骤所在电脑')).toBeNull()
  expect(screen.getByText('工作流所在电脑')).toBeTruthy()
})

it.each(['self', 'third-paired', 'unpaired'] as const)(
  'opens remote workflow step sessions through openStepSession from Overview detail (%s)',
  async (target) => {
    const HOST_A = 'a'.repeat(32)
    const SELF_ON_A = 'b'.repeat(32)
    const HOST_C = 'c'.repeat(32)
    const D_ON_A = 'd'.repeat(32)
    const C_ON_A = 'e'.repeat(32)
    const now = Date.now()

    useHostsStore.setState({
      status: {
        self: {
          name: 'Host B',
          hostId: 'self-b',
          platform: 'darwin',
          version: '0.2.21',
          model: '',
        },
        hosts: [
          {
            id: HOST_A,
            name: 'Host A',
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
        ],
        plainTextKey: false,
        keyFailed: false,
      },
    })
    rpc.followRemoteHosts((id) => id === HOST_A || id === HOST_C)
    rpc.followComputerIds({
      hostOfDevice: (id) => (id === C_ON_A ? HOST_C : null),
      isSelf: (id) => id === SELF_ON_A,
    })

    const stepHostId = target === 'self' ? SELF_ON_A : target === 'third-paired' ? C_ON_A : D_ON_A
    const stepSessionId =
      target === 'self'
        ? 'step-on-b'
        : target === 'third-paired'
          ? sessionKey(HOST_C, 'step-on-c')
          : sessionKey(D_ON_A, 'step-on-d')
    const stepProjectPath =
      target === 'self'
        ? onHost(SELF_ON_A, '/work-b')
        : target === 'third-paired'
          ? onHost(C_ON_A, '/work-c')
          : undefined

    const steps: TaskView['steps'] = [
      {
        id: 'step-1',
        name: 'Remote step',
        state: 'done',
        hostId: stepHostId,
        projectPath: stepProjectPath,
        rounds: 1,
        agentId: 'codex',
        sessionId: stepSessionId,
        startedAt: now - 1_000,
        endedAt: now,
      },
    ]
    const taskId = `kettu-host:${HOST_A}:flow-1`
    const view: TaskView = {
      id: taskId,
      title: 'Cross-host flow',
      text: 'Cross-host flow',
      projectPath: onHost(HOST_A, '/task'),
      workflowId: 'checks',
      workflowName: 'Checks',
      workflowHash: 'hash',
      workflow: {
        format: 2,
        name: 'Checks',
        description: '',
        locales: {},
        sendBackLimit: 3,
        steps: [
          {
            id: 'step-1',
            name: 'Remote step',
            prompt: 'Run check',
            by: 'agent',
            handIn: 'note',
            youReview: false,
            outcomes: [],
            hint: null,
            reviewOf: [],
            tools: { mcp: [], skills: [] },
          },
        ],
      },
      steps,
      status: 'running',
      end: null,
      at: 1,
      needsYou: false,
      error: false,
      running: true,
      branch: null,
      worktreePath: null,
      agents: ['codex'],
      pinnedAt: null,
      archivedAt: null,
      unread: false,
      createdAt: now - 1_000,
      updatedAt: now,
      from: null,
      pins: {},
      notes: [],
      rounds: [],
      waiting: [],
      arrows: [],
      needs: [],
    }

    try {
      useTasksStore.setState({
        summaries: { [taskId]: view },
        views: { [taskId]: view },
        hosts: { [taskId]: HOST_A },
      })
      await showOverview()
      fireEvent.click(document.querySelector(`[data-overview-row="task:${taskId}"] .k-ov-l1`)!)
      await settle()
      fireEvent.click(screen.getByRole('button', { name: '打开这一步的会话' }))
      await settle()

      const expectedView =
        target === 'self'
          ? { kind: 'session', sessionId: 'step-on-b', projectPath: '/work-b' }
          : target === 'third-paired'
            ? {
                kind: 'session',
                sessionId: sessionKey(HOST_C, 'step-on-c'),
                projectPath: onHost(HOST_C, '/work-c'),
              }
            : {
                kind: 'session',
                sessionId: sessionKey(D_ON_A, 'step-on-d'),
                projectPath: onHost(D_ON_A, ''),
              }

      expect(allPanes(useViewStore.getState().layout)[0]?.view).toEqual(expectedView)
      if (target === 'self') {
        expect(rpc.sessionHost('step-on-b')).toBeNull()
      }
    } finally {
      rpc.followComputerIds({ hostOfDevice: () => null, isSelf: () => null })
      rpc.followRemoteHosts(() => true)
      rpc.forgetHostSessions(HOST_A)
      rpc.forgetHostSessions(HOST_C)
      rpc.forgetHostSessions(D_ON_A)
      rpc.forgetSessionHost('step-on-b')
    }
  },
)
