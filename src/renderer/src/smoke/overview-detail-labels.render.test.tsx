import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TaskView } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import * as rpc from '@renderer/lib/host'
import { applyLanguage, currentLocale } from '@renderer/lib/i18n'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview } from '@renderer/stores/view'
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
