import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as actions from '@renderer/app/actions'
import * as notifications from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import * as narrow from '@renderer/features/shell/narrow'
import {
  resetArchiveConfirmState,
  useArchiveQuestion,
} from '@renderer/features/sidebar/archive-confirm-model'
import * as runningWork from '@renderer/features/sidebar/running-work'
import { applyLanguage } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useProjectsStore } from '@renderer/stores/projects'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const api = window.kettu

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  await settle()
  useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
  useRoutinesStore.setState({ byId: {}, order: [] })
  useOverviewUiStore.getState().resetForTests()
  openOverview()
})

afterEach(() => {
  cleanup()
  resetArchiveConfirmState()
  Object.defineProperty(window, 'kettu', { value: api, configurable: true })
  vi.restoreAllMocks()
})

async function showPage() {
  render(
    <TooltipProvider delay={0}>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
}

const bar = () => document.querySelector<HTMLElement>('[data-kettu-region="overview-batch-bar"]')!
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-overview-row]')]

it('shows the unread Inbox count when the project list is empty', async () => {
  useSessionsStore.getState().setAll([])
  useProjectsStore.setState({ projects: [] })
  const at = Date.now()
  useAgentInboxStore.setState({
    byId: {
      report: {
        id: 'report',
        sessionId: 'finished',
        routineId: 'weekly',
        sender: { kind: 'routine', id: 'weekly' },
        kind: 'report',
        renderKind: 'report',
        title: 'Weekly report',
        taskTitle: 'Report',
        createdAt: at,
        updatedAt: at,
        status: 'done',
        unread: true,
        done: { answer: 'approve', at, label: 'Done', outcome: 'Ready' },
      },
    },
    hosts: { report: null },
    loaded: true,
  })
  await showPage()
  const empty = document.querySelector('[data-kettu-region="overview-empty"]')!
  expect(empty.textContent).toContain('1 unread item')
})

it('limits batch actions to visible projects even when a group folds after Select all', async () => {
  const base = useSessionsStore.getState().byId.running!
  const project = useProjectsStore.getState().projects[0]!
  const projects = Array.from({ length: 20 }, (_, i) => ({
    ...project,
    name: 'Project ' + i,
    path: '/work/pr-' + i,
  }))
  useProjectsStore.setState({ projects })
  useSessionsStore.getState().setAll(
    Array.from({ length: 200 }, (_, i) => ({
      ...base,
      id: 's-' + i,
      title: 'Session ' + i,
      projectPath: projects[i % 20]!.path,
    })),
  )
  await showPage()
  expect(rows()).toHaveLength(200)
  const groups = document.querySelectorAll<HTMLButtonElement>('.k-ov-gh')
  expect(groups).toHaveLength(20)
  fireEvent.click(groups[0]!)
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(screen.getByText('Select all'))
  expect(useOverviewUiStore.getState().pickedKeys).toHaveLength(190)
  fireEvent.click(groups[1]!)
  await settle()
  const visible = rows().map((row) => row.dataset.overviewRow)
  expect(visible).toHaveLength(180)
  expect(bar().textContent).toContain('180')
  expect(useOverviewUiStore.getState().pickedKeys).toEqual(visible)
  fireEvent.click(groups[0]!)
  fireEvent.click(groups[1]!)
  expect(useOverviewUiStore.getState().pickedKeys).toEqual(visible)
})

it('stops only confirmed picks and names the one that failed', async () => {
  const base = useSessionsStore.getState().byId.running!
  useSessionsStore
    .getState()
    .setAll([
      base,
      { ...base, id: 'unpicked', title: 'Leave running' },
      { ...base, id: 'offline', title: 'Offline session' },
    ])
  const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  const stopped: string[] = []
  const request = async (method: string, params: { sessionId: string }) => {
    if (method !== 'sessions.cancel') return
    stopped.push(params.sessionId)
    if (params.sessionId === 'offline') throw new Error('Offline')
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: { ...api, agents: { ...api.agents, request } },
  })
  await showPage()
  expect(rows()).toHaveLength(3)
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(document.querySelector('[data-overview-row="session:running"]')!)
  fireEvent.click(document.querySelector('[data-overview-row="session:offline"]')!)
  fireEvent.click(bar().querySelectorAll('button')[1]!)
  await settle()
  expect(stopped).toEqual([])
  const confirm = [document.body, ...getProtectedOverlayRoots()]
    .flatMap((root) => [...root.querySelectorAll('button')])
    .find((button) => button.textContent?.trim() === 'Stop')
  fireEvent.click(confirm!)
  await settle()
  expect(stopped.sort()).toEqual(['offline', 'running'])
  expect(notify.mock.calls.map(([text]) => text)).toContain(
    'Stopped 1 of 2. Failed: Offline session',
  )
})

it('asks before archiving, leaves unpicked children and undoes only successful rows', async () => {
  const parent = useSessionsStore.getState().byId.finished!
  const child = { ...parent, id: 'child', parentId: parent.id }
  const other = { ...parent, id: 'other', title: 'Other session' }
  useSessionsStore.getState().setAll([parent, child, other])
  const check = vi.spyOn(runningWork, 'workAtStake').mockResolvedValue({
    ...runningWork.EMPTY_WORK_AT_STAKE,
    items: [
      {
        key: 'turn',
        kind: 'turn',
        name: 'Running turn',
        count: 1,
        agentId: parent.agentId,
        hostId: null,
        sessionId: parent.id,
      },
    ],
  })
  const archive = vi
    .spyOn(actions, 'archiveMany')
    .mockImplementation(async (ids) =>
      ids.map((id) =>
        id === parent.id
          ? { status: 'fulfilled' as const, value: undefined }
          : { status: 'rejected' as const, reason: new Error('Host offline') },
      ),
    )
  const undo = vi.spyOn(actions, 'unarchiveSession').mockResolvedValue()
  const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  await showPage()
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(screen.getByText('Select all'))
  fireEvent.click(bar().querySelectorAll('button')[2]!)
  await settle()
  expect(check).toHaveBeenCalledTimes(1)
  expect(archive).not.toHaveBeenCalled()
  const question = useArchiveQuestion.getState().question
  if (!question) throw new Error('Expected a confirmation for the running turn')
  await act(async () =>
    question.answer(question.kind === 'running' ? question.decided : { subSessions: true }),
  )
  await settle()
  expect(archive).toHaveBeenCalledWith(expect.arrayContaining([parent.id, other.id]), false)
  expect(archive.mock.calls[0]![0]).toHaveLength(2)
  const result = notify.mock.calls.find(([text]) => text.includes('Host offline'))
  expect(result?.[0]).toContain('1')
  expect(result?.[0]).toContain('2')
  await act(async () => result![1]!.onClick(document.createElement('button')))
  expect(undo).toHaveBeenCalledExactlyOnceWith(parent.id)
})

it('announces keyboard picks on a narrow window without projects', async () => {
  vi.spyOn(narrow, 'useNarrowWindow').mockReturnValue(true)
  useProjectsStore.setState({ projects: [] })
  const session = { ...useSessionsStore.getState().byId.running!, scratch: true }
  useSessionsStore.getState().setAll([session])
  await showPage()
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  const row = screen.getByRole('button', { name: /Session running/ })
  row.focus()
  expect(document.activeElement).toBe(row)
  fireEvent.keyDown(row, { key: ' ' })
  expect(row.getAttribute('aria-pressed')).toBe('true')
  fireEvent.keyDown(row, { key: ' ', repeat: true })
  expect(row.getAttribute('aria-pressed')).toBe('true')
  fireEvent.keyDown(row, { key: 'Enter' })
  expect(row.getAttribute('aria-pressed')).toBe('false')
  expect(bar().querySelectorAll('button')[1]!.disabled).toBe(true)
})
