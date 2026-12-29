import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { sessionKey } from '@shared/session-keys'
import type { TaskSummary } from '@shared/workflow'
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
import * as rpc from '@renderer/lib/host'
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

function workflow(rounds: number): TaskSummary {
  const session = useSessionsStore.getState().byId.running!
  const at = session.turnStartedAt!
  return {
    id: 'release',
    title: 'Release',
    workflowId: 'publish',
    workflowName: 'Publish',
    projectPath: session.projectPath,
    status: 'running',
    end: null,
    steps: [
      {
        id: 'review',
        name: 'Review',
        state: 'running',
        rounds,
        agentId: session.agentId,
        sessionId: 'review-session',
        startedAt: at,
        roundStartedAt: at + rounds - 1,
        endedAt: null,
      },
    ],
    at: 1,
    needsYou: false,
    error: false,
    running: true,
    branch: null,
    worktreePath: null,
    agents: [session.agentId],
    pinnedAt: null,
    archivedAt: null,
    unread: false,
    createdAt: at,
    updatedAt: at + rounds,
  }
}

function confirmStop() {
  const confirm = [document.body, ...getProtectedOverlayRoots()]
    .flatMap((root) => [
      ...root.querySelectorAll('[data-slot="alert-dialog-content"][data-open] button'),
    ])
    .find((button) => button.textContent?.trim() === 'Stop')
  fireEvent.click(confirm!)
}

it.each([null, '/work/kettu'])(
  'stops only the owning routine on another computer (%s)',
  async (projectPath) => {
    seedStores()
    const original = useRoutinesStore.getState().byId['r-000000000002']!
    const id = rpc.routineKey('studio', original.id)
    const remote = {
      ...original,
      id,
      projectPath,
      activeRun: { ...original.activeRun!, routineId: id, id: 'remote-run' },
    }
    useRoutinesStore.setState({
      byId: { [id]: remote, [original.id]: original },
      order: [id, original.id],
    })
    await showPage()
    const pending = Promise.withResolvers<void>()
    const cancel = vi
      .spyOn(rpc, 'hostAt')
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(undefined)
    const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
    const stop = (key: string) =>
      rows()
        .find((r) => r.dataset.overviewRow === 'routine:' + key)!
        .querySelector<HTMLButtonElement>('.k-ov-act')!
    fireEvent.click(stop(id))
    expect(stop(id).disabled).toBe(true)
    fireEvent.click(stop(id))
    expect(stop(original.id).disabled).toBe(false)
    fireEvent.click(stop(original.id))
    expect(cancel.mock.calls).toEqual([
      ['studio', 'routines.cancelRun', { runId: 'remote-run' }],
      [null, 'routines.cancelRun', { runId: original.activeRun!.id }],
    ])
    await act(async () => pending.reject(new Error('Remote host busy')))
    expect(notify.mock.calls[0]?.[0]).toContain('Remote host busy')
    expect(stop(id).disabled).toBe(false)
    fireEvent.click(stop(id))
    expect(cancel).toHaveBeenCalledTimes(3)
  },
)

it('keeps Run now independent across routine rows and retries a failed start', async () => {
  seedStores()
  const first = useRoutinesStore.getState().byId['r-000000000001']!
  const second = { ...first, id: 'second' }
  useRoutinesStore.setState({ byId: { [first.id]: first, second }, order: [first.id, second.id] })
  const pending = Promise.withResolvers<never>()
  const run = vi
    .spyOn(useRoutinesStore.getState(), 'runNow')
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValue(new Error('Routine host offline'))
  const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  await showPage()
  const runButtons = () => screen.getAllByRole('button', { name: 'Run now' }) as HTMLButtonElement[]
  fireEvent.click(runButtons()[0]!)
  fireEvent.click(runButtons()[0]!)
  fireEvent.click(runButtons()[1]!)
  await settle()
  expect(run).toHaveBeenCalledTimes(2)
  expect(runButtons().map((b) => b.disabled)).toEqual([true, false])
  expect(notify.mock.calls[0]?.[0]).toContain('Routine host offline')
  await act(async () => pending.reject(new Error('Timeout')))
  expect(runButtons()[0]!.disabled).toBe(false)
})

it('blocks repeat stops only on the row still awaiting a reply', async () => {
  const first = useSessionsStore.getState().byId.running!
  const second = { ...first, id: 'second' }
  const cut = useSessionsStore.getState().byId.finished!
  useSessionsStore
    .getState()
    .setAll([first, second, { ...cut, interrupted: { at: Date.now(), reason: 'restart' } }])
  await showPage()
  const pending = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<{ resumed: boolean }>()
  const cancel = vi
    .spyOn(rpc, 'host')
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(resume.promise)
  const stop = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-overview-row="session:${id}"] .k-ov-act`)!
  fireEvent.click(stop(first.id))
  expect(stop(first.id).disabled).toBe(true)
  fireEvent.click(stop(first.id))
  fireEvent.click(stop(second.id))
  const go = document.querySelector<HTMLButtonElement>('.k-ov-go')!
  fireEvent.click(go)
  fireEvent.click(go)
  await settle()
  expect(stop(first.id).disabled).toBe(true)
  expect(stop(second.id).disabled).toBe(false)
  expect(go.disabled).toBe(true)
  expect(cancel.mock.calls).toEqual([
    ['sessions.cancel', { sessionId: first.id }],
    ['sessions.cancel', { sessionId: second.id }],
    ['sessions.resumeInterrupted', { sessionId: cut.id }],
  ])
  await act(async () => pending.resolve())
  expect(stop(first.id).disabled).toBe(false)
  expect(go.disabled).toBe(true)
  await act(async () => resume.resolve({ resumed: false }))
  expect(go.disabled).toBe(false)
})

it('keeps a stuck step ahead of parallel work and interrupted sessions out of Running', async () => {
  const task = workflow(1)
  const current = task.steps[0]!
  const stuck: TaskSummary = {
    ...task,
    needsYou: true,
    needKinds: ['stuck'],
    error: true,
    steps: [
      current,
      { ...current, id: 'merge', name: 'Merge changes', state: 'error', sessionId: null },
    ],
  }
  useTasksStore.setState({ summaries: { release: stuck } })
  const cut = useSessionsStore.getState().byId.finished!
  const running = useSessionsStore.getState().byId.running!
  useSessionsStore
    .getState()
    .setAll([running, { ...cut, interrupted: { at: Date.now(), reason: 'restart' } }])
  await showPage()
  const row = (key: string) => rows().find((r) => r.dataset.overviewRow === key)!
  expect(row('task:release').querySelector('[data-s="wait"]')).toBeTruthy()
  expect(row('task:release').querySelector('.k-ov-now')?.textContent).toContain('Merge changes')
  expect(row('task:release').querySelector('.k-ov-act:not([data-ic])')).toBeNull()
  expect(row('session:running').querySelector('[data-s="run"]')).toBeTruthy()
  expect(row('session:finished').querySelector('[data-s="cut"]')).toBeTruthy()
  expect(row('session:finished').querySelector('.k-ov-now')?.textContent).toBe('Interrupted')
})

it('confirms a permanent stop per workflow and releases only the failed row for retry', async () => {
  const release = { ...workflow(1), branch: 'release-work' }
  const docs = { ...workflow(1), id: 'docs', title: 'Docs' }
  useTasksStore.setState({ summaries: { release, docs } })
  await showPage()
  const pending = Promise.withResolvers<never>()
  const request = vi
    .spyOn(rpc, 'host')
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValue(new Error('Docs offline'))
  const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  const stop = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-overview-row="task:${id}"] .k-ov-act`)!
  const dialog = () =>
    [document.body, ...getProtectedOverlayRoots()].flatMap((root) => [
      ...root.querySelectorAll('[data-slot="alert-dialog-content"][data-open]'),
    ])[0]!
  fireEvent.click(stop('release'))
  await settle()
  expect(request).not.toHaveBeenCalled()
  expect(dialog().textContent).toContain('cannot resume')
  expect(dialog().textContent).toContain('branches')
  fireEvent.click(
    [...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Keep running')!,
  )
  await settle()
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(stop('release'))
  await settle()
  confirmStop()
  await settle()
  expect(stop('release').disabled).toBe(true)
  fireEvent.click(stop('release'))
  expect(stop('docs').disabled).toBe(false)
  fireEvent.click(stop('docs'))
  await settle()
  expect(dialog().textContent).toContain('Docs')
  expect(dialog().textContent).not.toContain('branches')
  confirmStop()
  await settle()
  expect(request.mock.calls).toEqual([
    ['tasks.cancel', { taskId: 'release' }],
    ['tasks.cancel', { taskId: 'docs' }],
  ])
  expect(stop('release').disabled).toBe(true)
  expect(stop('docs').disabled).toBe(false)
  expect(notify.mock.calls.at(-1)?.[0]).toContain('Docs offline')
  await act(async () => pending.reject(new Error('Release offline')))
  expect(stop('release').disabled).toBe(false)
  expect(notify.mock.calls.at(-1)?.[0]).toContain('Release offline')
})

it('dismisses stale workflow confirmation without cancelling or reopening it', async () => {
  const task = workflow(1)
  useTasksStore.setState({ summaries: { release: task } })
  await showPage()
  const request = vi.spyOn(rpc, 'host')
  const confirm = () =>
    [document.body, ...getProtectedOverlayRoots()].flatMap((root) => [
      ...root.querySelectorAll('[data-slot="alert-dialog-content"][data-open]'),
    ])
  fireEvent.click(document.querySelector('[data-overview-row="task:release"] .k-ov-act')!)
  await settle()
  expect(confirm()).toHaveLength(1)
  const change = async (needsYou: boolean) => {
    act(() => useTasksStore.setState({ summaries: { release: { ...task, needsYou } } }))
    await settle()
  }
  await change(true)
  expect(confirm()).toHaveLength(0)
  await change(false)
  expect(confirm()).toHaveLength(0)
  expect(request.mock.calls.some(([method]) => method === 'tasks.cancel')).toBe(false)
})

it('reports partial archive undo and retries only unsuccessful rows', async () => {
  const first = useSessionsStore.getState().byId.finished!
  const second = { ...first, id: 'second', title: 'Failed row' }
  useSessionsStore.getState().setAll([first, second])
  vi.spyOn(runningWork, 'workAtStake').mockResolvedValue(runningWork.EMPTY_WORK_AT_STAKE)
  vi.spyOn(actions, 'archiveMany').mockImplementation(async (ids) =>
    ids.map(() => ({ status: 'fulfilled' as const, value: undefined })),
  )
  const undo = vi.spyOn(actions, 'unarchiveSession').mockImplementation(async (id) => {
    if (id === second.id) throw new Error('Host offline')
  })
  const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  await showPage()
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(screen.getByText('Select all'))
  fireEvent.click(bar().querySelectorAll('button')[2]!)
  await settle()
  const clickAction = async () => {
    const action = notify.mock.calls.at(-1)?.[1]
    await act(async () => action!.onClick(document.createElement('button')))
    await settle()
  }
  await clickAction()
  expect(undo).toHaveBeenCalledTimes(2)
  const partial = notify.mock.calls.at(-1)!
  expect(partial[0]).toContain('1 of 2')
  expect(partial[2]?.description).toContain('Failed row')
  expect(partial[1]?.label).toBe('Retry')
  undo.mockResolvedValue(undefined)
  await clickAction()
  expect(undo).toHaveBeenCalledTimes(3)
  expect(undo).toHaveBeenLastCalledWith('second')
})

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
  confirmStop()
  await settle()
  expect(stopped.sort()).toEqual(['offline', 'running'])
  expect(notify.mock.calls.map(([text]) => text)).toContain(
    'Stopped 1 of 2. Failed: Offline session',
  )
  // yuyu: A failed selection stays available for another attempt.
  expect(useOverviewUiStore.getState().pickedKeys).toEqual(['session:offline'])
})

it('excludes picked workflows hidden by the Sessions filter from batch stop', async () => {
  vi.spyOn(narrow, 'useNarrowWindow').mockReturnValue(false)
  const local = useSessionsStore.getState().byId.running!
  useSessionsStore.getState().setAll([local])
  useTasksStore.setState({ summaries: { release: workflow(1) } })
  const stopped: string[] = []
  const request = async (method: string) => {
    if (method === 'sessions.cancel' || method === 'tasks.cancel') stopped.push(method)
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: { ...api, agents: { ...api.agents, request } },
  })
  await showPage()
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(screen.getByText('Select all'))
  expect(bar().textContent).toContain('Stop 2')
  fireEvent.click(document.querySelector('[data-overview-filter="chat"]')!)
  expect(bar().textContent).toContain('Stop 1')
  fireEvent.click(bar().querySelectorAll('button')[1]!)
  await settle()
  confirmStop()
  await settle()
  expect(stopped).toEqual(['sessions.cancel'])
})

it('leaves new remote turns and workflow rounds out of an open Stop confirmation', async () => {
  const local = useSessionsStore.getState().byId.running!
  const remote = {
    ...local,
    id: sessionKey('studio', local.id),
    projectPath: `kettu-host:studio:${local.projectPath}`,
  }
  const sessions = useSessionsStore.getState()
  sessions.setAll([local])
  sessions.setAll([remote], 'studio')
  onTestFinished(() => sessions.setAll([], 'studio'))
  useTasksStore.setState({ summaries: { release: workflow(1) } })
  const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  const stopped: string[] = []
  const request = async (method: string, params: { sessionId: string }) => {
    if (method === 'sessions.cancel') stopped.push(params.sessionId)
    if (method === 'tasks.cancel') stopped.push('workflow')
  }
  const remoteRequest = async (_id: string, method: string) => {
    if (method === 'sessions.cancel') stopped.push('remote')
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: {
      ...api,
      agents: { ...api.agents, request },
      hosts: { ...api.hosts, request: remoteRequest },
    },
  })
  await showPage()
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(screen.getByText('Select all'))
  expect(bar().textContent).toContain('Stop 3')
  fireEvent.click(bar().querySelectorAll('button')[1]!)
  await settle()
  await act(async () => {
    sessions.setAll([{ ...local, updatedAt: local.updatedAt + 1 }])
    sessions.setAll([{ ...remote, turnStartedAt: remote.turnStartedAt! + 1 }], 'studio')
    useTasksStore.setState({ summaries: { release: workflow(2) } })
  })
  confirmStop()
  await settle()
  expect(stopped).toEqual([local.id])
  expect(useOverviewUiStore.getState().pickedKeys.toSorted()).toEqual([
    `session:${remote.id}`,
    'task:release',
  ])
  expect(notify).toHaveBeenCalled()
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
  // yuyu: The archive receipt only settles the rows it actually archived.
  expect(useOverviewUiStore.getState().pickedKeys).toEqual(['session:other'])
  await act(async () => result![1]!.onClick(document.createElement('button')))
  expect(undo).toHaveBeenCalledExactlyOnceWith(parent.id)
  check.mockResolvedValue(runningWork.EMPTY_WORK_AT_STAKE)
  fireEvent.click(bar().querySelectorAll('button')[2]!)
  await settle()
  expect(archive).toHaveBeenLastCalledWith([other.id], false)
})

it('skips a session that started a new turn during archive confirmation', async () => {
  const first = useSessionsStore.getState().byId.finished!
  const next = { ...first, id: 'other' }
  useSessionsStore.getState().setAll([first, next])
  vi.spyOn(runningWork, 'workAtStake').mockResolvedValue({
    ...runningWork.EMPTY_WORK_AT_STAKE,
    unverified: true,
    unverifiedSessionIds: [first.id],
  })
  const archive = vi
    .spyOn(actions, 'archiveMany')
    .mockImplementation(async (ids) =>
      ids.map(() => ({ status: 'fulfilled' as const, value: undefined })),
    )
  vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  await showPage()
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(screen.getByText('Select all'))
  fireEvent.click(bar().querySelectorAll('button')[2]!)
  await settle()
  const question = useArchiveQuestion.getState().question
  if (question?.kind !== 'running') throw new Error('Expected an archive question')
  await act(async () => {
    useSessionsStore
      .getState()
      .setAll([{ ...first, status: 'running', attention: 'none', turnStartedAt: Date.now() }, next])
  })
  await act(async () => question.answer(question.decided))
  await settle()
  expect(archive).toHaveBeenCalledExactlyOnceWith([next.id], false)
  expect(useOverviewUiStore.getState().pickedKeys).toEqual([`session:${first.id}`])
})

it('keeps a pick added while the previous archive is still in flight', async () => {
  const first = useSessionsStore.getState().byId.finished!
  const next = { ...first, id: 'next' }
  useSessionsStore.getState().setAll([first, next])
  vi.spyOn(runningWork, 'workAtStake').mockResolvedValue(runningWork.EMPTY_WORK_AT_STAKE)
  vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  const receipt = Promise.withResolvers<PromiseSettledResult<void>[]>()
  const archive = vi.spyOn(actions, 'archiveMany').mockReturnValue(receipt.promise)
  await showPage()
  fireEvent.click(document.querySelector('[data-overview-pick]')!)
  fireEvent.click(document.querySelector('[data-overview-row="session:finished"]')!)
  fireEvent.click(bar().querySelectorAll('button')[2]!)
  await settle()
  expect(archive).toHaveBeenCalledExactlyOnceWith([first.id], false)
  fireEvent.click(document.querySelector('[data-overview-row="session:next"]')!)
  await act(async () => receipt.resolve([{ status: 'fulfilled', value: undefined }]))
  expect(useOverviewUiStore.getState().pickedKeys).toEqual(['session:next'])
  expect(bar().textContent).toContain('1 selected')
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
