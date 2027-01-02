import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionKey } from '@shared/session-keys'
import type { SessionSnapshot, SessionView } from '@shared/thread'
import type { HeldByUser, TaskView } from '@shared/workflow'
import * as notifications from '@renderer/components/ui/toast'
import { CancelTaskDialog } from '@renderer/features/tasks/cancel-task-dialog'
import { ComposerTray } from '@renderer/features/session/composer-tray'
import { learnTaskHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSessionsStore } from '@renderer/stores/sessions'
import { tasksHostClosed, useTasksStore } from '@renderer/stores/tasks'
import {
  focusSession,
  forgetSession,
  rewatchHost,
  useThreadsStore,
  type Replica,
} from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const taskId = 'tray-task'
const stepId = 'check'
const owner = 'a'.repeat(32)
const worker = 'b'.repeat(32)
const sessionId = sessionKey(worker, 'pinned')
const ref = { taskId, stepId, roundId: 'round', round: 1 }
const local = vi.fn()
const remote = vi.fn()
let reply: ReturnType<typeof Promise.withResolvers<TaskView>>

function view(heldByUser?: HeldByUser, status: TaskView['status'] = 'running'): TaskView {
  return {
    id: taskId,
    status,
    projectPath: '/work',
    agents: [],
    needs: [],
    steps: [{ id: stepId, name: 'Check', sessionId, rounds: 1, heldByUser, hostId: worker }],
    rounds: [
      { id: ref.roundId, stepId, n: 1, sessionId, state: 'working', heldByUser, hostId: worker },
    ],
    updatedAt: 1,
  } as unknown as TaskView
}

function tray(status: SessionView['status'] = 'ready', id = sessionId) {
  return (
    <ComposerTray
      session={{ id, status } as SessionView}
      agentId="codex"
      hostId={worker}
      computerView={null}
      showBackground={false}
    />
  )
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const row = () => document.querySelector('[data-section="workflow"]')

function workerConnection(state: 'connecting' | 'offline' | 'online') {
  const status = useHostsStore.getState().status!
  const online = status.hosts![0]!
  const connection = state === 'online' ? online.connection : { state }
  useHostsStore.setState({
    status: {
      ...status,
      hosts: [
        { ...online, id: owner },
        { ...online, id: worker, connection },
      ],
    },
  })
}

function snapshot(kept: boolean, status: Replica['status'], run: SessionView['status'] = 'ready') {
  const state = { session: { id: sessionId, status: run } }
  const replica = { state, status, kept: kept || undefined } as Replica
  useThreadsStore.setState({ replicas: { [sessionId]: replica } })
}

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  await settle()
  workerConnection('online')
  snapshot(false, 'ready')
  const session = useSessionsStore.getState().byId.pinned!
  useSessionsStore.getState().upsert({
    ...session,
    id: sessionId,
    projectPath: onHost(worker, session.projectPath),
    task: ref,
  })
  useTasksStore.setState({ summaries: {}, views: {}, hosts: {}, stepActions: {} })
  reply = Promise.withResolvers<TaskView>()
  local.mockReset().mockReturnValue(reply.promise)
  remote.mockReset().mockReturnValue(reply.promise)
  const api = window.kettu
  const agents = {
    request: (method: string, params: unknown) =>
      method.startsWith('tasks.')
        ? local(method, params)
        : api.agents.request(method as never, params as never),
  }
  const hosts = {
    request: (id: string, method: string, params: unknown) =>
      method.startsWith('tasks.')
        ? remote(id, method, params)
        : api.hosts.request(id, method as never, params as never),
  }
  vi.stubGlobal(
    'kettu',
    new Proxy(api, {
      get(target, key) {
        if (key === 'agents') return agents
        if (key === 'hosts') return hosts
        return Reflect.get(target, key)
      },
    }),
  )
  vi.spyOn(notifications, 'toast').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  learnTaskHost(taskId, null)
})

it.each([
  ['stopped', 'Keep going', 'Stop workflow'],
  ['talking', 'Stop workflow', 'Keep going'],
] as const)('shows the right primary action when %s', (held, quiet, primary) => {
  useTasksStore.getState().receive(view(held), null)
  render(tray())
  expect(row()?.getAttribute('data-workflow-tray')).toBe(held)
  expect(row()?.querySelector('.ks-tray-btn--quiet')?.textContent).toBe(quiet)
  expect(row()?.querySelector('.ks-tray-btn--primary')?.textContent).toBe(primary)
})

it('only offers a return to the source after cancellation', () => {
  const task = view(undefined, 'cancelled')
  useTasksStore.getState().receive(task, null)
  render(tray())
  expect(row()?.textContent).toContain('Workflow stopped')
  expect(row()?.querySelectorAll('button')).toHaveLength(0)
  act(() => useTasksStore.getState().receive({ ...task, from: { sessionId: 'finished' } }, null))
  expect(row()?.querySelectorAll('button')).toHaveLength(1)
  fireEvent.click(button('Back to the conversation'))
  expect(useViewStore.getState().main).toMatchObject({ sessionId: 'finished' })
})

it('uses a newer summary when the cached view still shows a hold', () => {
  const held = view('talking')
  useTasksStore.getState().receive(held, null)
  render(tray())
  expect(row()).toBeTruthy()
  act(() => useTasksStore.setState({ summaries: { [taskId]: { ...view(), updatedAt: 2 } } }))
  expect(row()).toBeNull()
})

it('drops a stop confirmation when a different session takes over the step', async () => {
  const held = view('talking')
  useTasksStore.getState().receive(held, null)
  render(tray())
  fireEvent.click(button('Stop workflow'))
  await screen.findByRole('alertdialog')
  const steps = [{ ...held.steps[0]!, sessionId: 'next', rounds: 2 }]
  act(() => useTasksStore.getState().receive({ ...held, steps }, null))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(row()).toBeNull()
  expect(local).not.toHaveBeenCalled()
})

it('hides active turns, archived sessions, previous rounds and completed tasks', () => {
  const held = view('stopped')
  const tasks = useTasksStore.getState()
  tasks.receive(held, null)
  const { rerender } = render(tray('running'))
  expect(row()).toBeNull()
  rerender(tray('awaiting_permission'))
  expect(row()).toBeNull()
  rerender(tray())
  expect(row()).toBeTruthy()
  const session = useSessionsStore.getState().byId[sessionId]!
  act(() => useSessionsStore.getState().upsert({ ...session, archivedAt: 123 }))
  expect(row()).toBeNull()
  act(() => useSessionsStore.getState().upsert(session))
  expect(row()).toBeTruthy()
  act(() => tasks.receive({ ...held, steps: [{ ...held.steps[0]!, rounds: 2 }] }, null))
  expect(row()).toBeNull()
  act(() => tasks.receive(view(undefined, 'done'), null))
  expect(row()).toBeNull()
})

it('sends one retry to the workflow host and unlocks both actions on failure', async () => {
  const session = useSessionsStore.getState().byId[sessionId]!
  useSessionsStore.getState().upsert({ ...session, task: null })
  const task = { ...view('talking'), projectPath: onHost(owner, '/work') }
  useTasksStore.getState().receive(task, owner)
  const check = Promise.withResolvers<TaskView>()
  remote.mockReturnValueOnce(check.promise)
  render(tray())
  const retry = button('Keep going')
  const stop = button('Stop workflow')
  fireEvent.click(retry)
  fireEvent.click(retry)
  fireEvent.click(stop)
  expect(retry.disabled && stop.disabled).toBe(true)
  expect(remote.mock.calls).toEqual([[owner, 'tasks.get', { taskId }]])
  await act(async () => check.resolve(view('talking')))
  expect(remote.mock.calls[1]).toEqual([owner, 'tasks.retry', { taskId, stepId }])
  expect(retry.disabled && stop.disabled).toBe(true)
  expect(local).not.toHaveBeenCalled()
  await act(async () => reply.reject(new Error('Could not resume')))
  expect(notifications.toast).toHaveBeenCalledWith('Could not resume')
  expect(retry.disabled || stop.disabled).toBe(false)
  remote.mockResolvedValueOnce(view('talking')).mockResolvedValueOnce(view())
  await act(async () => {
    fireEvent.click(retry)
  })
  expect(row()).toBeNull()
})

it('does not write locally when the workflow host goes offline', () => {
  useTasksStore.getState().receive(view('talking'), 'build')
  learnTaskHost(taskId, null)
  render(tray())
  fireEvent.click(button('Keep going'))
  fireEvent.click(button('Stop workflow'))
  expect(notifications.toast).toHaveBeenCalledTimes(2)
  expect(local).not.toHaveBeenCalled()
  expect(remote).not.toHaveBeenCalled()
  expect(button('Keep going').disabled).toBe(false)
})

it.each([
  ['pending list', 'stopped', 'Keep going'],
  ['failed list', 'stopped', 'Stop workflow'],
  ['failed confirmation read', 'talking', 'Stop workflow'],
  ['advanced step', 'stopped', 'Stop workflow'],
  ['new round', 'talking', 'Stop workflow'],
  ['new session', 'talking', 'Keep going'],
  ['different hold', 'stopped', 'Stop workflow'],
  ['archived task', 'stopped', 'Keep going'],
] as const)('rechecks the held step before writing (%s)', async (scenario, held, action) => {
  const session = useSessionsStore.getState().byId[sessionId]!
  useSessionsStore.getState().upsert({ ...session, task: null })
  const tasks = useTasksStore.getState()
  tasks.receive({ ...view(held), projectPath: onHost(owner, '/work') }, owner)
  useTasksStore.setState({ views: {} })
  const list = Promise.withResolvers<TaskView[]>()
  const fresh = view(held)
  fresh.updatedAt++
  const step = fresh.steps[0]!
  const round = fresh.rounds[0]!
  if (scenario.endsWith('list')) step.heldByUser = round.heldByUser = undefined
  if (scenario === 'advanced step') {
    step.heldByUser = round.heldByUser = undefined
    round.state = 'done'
    fresh.steps.push({ ...step, id: 'publish', sessionId: 'other' })
  }
  if (scenario === 'new round') {
    step.rounds = round.n = 2
    round.id = 'next'
  }
  if (scenario === 'new session') step.sessionId = round.sessionId = 'other'
  if (scenario === 'different hold') step.heldByUser = round.heldByUser = 'talking'
  if (scenario === 'archived task') fresh.archivedAt = 123
  remote.mockImplementation((_id, method) => {
    if (method === 'tasks.list') return list.promise
    if (scenario === 'failed confirmation read') return Promise.reject(new Error('Could not read'))
    return Promise.resolve(fresh)
  })
  if (scenario.endsWith('list')) {
    tasksHostClosed(owner, true)
    const loading = tasks.load(owner)
    if (scenario === 'failed list') {
      list.reject(new Error('List failed'))
      await loading
      expect(useTasksStore.getState().remoteErrors[owner]).toBe('List failed')
    }
    remote.mockClear()
  }
  render(tray())
  expect(remote).not.toHaveBeenCalled()
  fireEvent.click(button(action))
  if (action === 'Stop workflow' && held === 'talking') {
    const dialog = await screen.findByRole('alertdialog')
    expect(remote).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: action }))
  }
  await settle()
  expect(local).not.toHaveBeenCalled()
  expect(remote.mock.calls).toEqual([[owner, 'tasks.get', { taskId }]])
  if (scenario === 'failed confirmation read') {
    expect(notifications.toast).toHaveBeenCalledWith('Could not read')
    expect(button('Keep going').disabled || button('Stop workflow').disabled).toBe(false)
  } else {
    expect(useTasksStore.getState().views[taskId]?.updatedAt).toBe(2)
    if (scenario === 'different hold')
      expect(row()?.getAttribute('data-workflow-tray')).toBe('talking')
    else if (scenario !== 'new round') expect(row()).toBeNull()
  }
  if (scenario === 'pending list') await act(async () => list.resolve([fresh]))
})

it('does not overwrite a newer list with a late check of the old hold', async () => {
  const tasks = useTasksStore.getState()
  tasks.receive(view('stopped'), null)
  const list = Promise.withResolvers<TaskView[]>()
  local.mockReturnValueOnce(list.promise)
  const loading = tasks.load(null)
  render(tray())
  fireEvent.click(button('Stop workflow'))
  await act(async () => {
    list.resolve([{ ...view(), updatedAt: 2 }])
    await loading
  })
  expect(row()).toBeNull()
  await act(async () => reply.resolve(view('stopped')))
  expect(row()).toBeNull()
  expect(local.mock.calls.map(([method]) => method)).toEqual(['tasks.list', 'tasks.get'])
})

it.each(['connecting', 'offline', 'loading', 'error', 'running'] as const)(
  'blocks resume independently of the workflow host (worker state: %s)',
  async (state) => {
    useTasksStore.getState().receive(view('stopped'), null)
    if (state === 'connecting' || state === 'offline') workerConnection(state)
    else snapshot(true, state === 'error' ? 'error' : 'loading')
    const { rerender } = render(tray())
    fireEvent.click(button('Keep going'))
    await settle()
    expect(local).not.toHaveBeenCalled()
    expect(remote).not.toHaveBeenCalled()
    if (state === 'running') {
      act(() => snapshot(false, 'ready', 'running'))
      rerender(tray('running'))
      expect(row()).toBeNull()
      expect(local).not.toHaveBeenCalled()
      expect(remote).not.toHaveBeenCalled()
      return
    }
    if (state !== 'loading') expect(button('Keep going').disabled).toBe(true)
    expect(button('Stop workflow').disabled).toBe(false)
    local.mockResolvedValueOnce(view('stopped')).mockResolvedValueOnce(view(undefined, 'cancelled'))
    fireEvent.click(button('Stop workflow'))
    await settle()
    expect(local.mock.calls.map(([method]) => method)).toEqual(['tasks.get', 'tasks.cancel'])
  },
)

it.each(['pending', 'failed', 'during get', 'refreshed'])(
  'waits for a fresh session after the worker reconnects (%s)',
  async (scenario) => {
    const page = (seq: number): SessionSnapshot => ({
      session: {
        id: 'pinned',
        status: 'ready',
        agentId: 'codex',
        projectPath: '/work',
      } as SessionView,
      entries: [],
      seq,
      older: null,
      plan: null,
    })
    const refresh = Promise.withResolvers<SessionSnapshot>()
    const request = window.kettu.hosts.request
    const requests = vi
      .spyOn(window.kettu.hosts, 'request')
      .mockImplementation((id, method, params) => {
        if (id === worker && method === 'sessions.watch') return Promise.resolve()
        if (id === worker && method === 'sessions.open') return Promise.resolve(page(1))
        if (id === worker && method === 'sessions.snapshot') return refresh.promise
        return request(id, method, params)
      })
    const replica = () => useThreadsStore.getState().replicas[sessionId]
    useThreadsStore.setState({ replicas: {} })
    try {
      await focusSession(sessionId)
      expect(replica()?.status).toBe('ready')
      useTasksStore.getState().receive(view('stopped'), null)
      render(tray())
      const retry = button('Keep going')
      expect(retry.disabled).toBe(false)
      if (scenario === 'during get') {
        fireEvent.click(retry)
        expect(local.mock.calls).toEqual([['tasks.get', { taskId }]])
      }
      act(() => workerConnection('connecting'))
      act(() => {
        workerConnection('online')
        rewatchHost(worker)
      })
      await settle()
      expect(requests).toHaveBeenCalledWith(worker, 'sessions.snapshot', { sessionId: 'pinned' })
      expect(replica()?.stale).toBe(true)
      expect(replica()?.kept).toBeFalsy()
      if (scenario === 'failed') refresh.reject(new Error('Snapshot failed'))
      if (scenario === 'refreshed') refresh.resolve(page(2))
      await settle()
      if (scenario === 'failed') expect(replica()?.status).toBe('error')
      if (scenario !== 'during get') fireEvent.click(retry)
      await act(async () => reply.resolve(view('stopped')))
      const resumed = scenario === 'refreshed'
      const methods = local.mock.calls.map(([method]) => method)
      expect(methods.filter((method) => method !== 'tasks.get')).toEqual(
        resumed ? ['tasks.retry'] : [],
      )
      expect(methods.filter((method) => method === 'tasks.get')).toHaveLength(
        resumed || scenario === 'during get' ? 1 : 0,
      )
      expect(retry.disabled).toBe(!resumed)
      if (!resumed) {
        local.mockClear()
        local
          .mockResolvedValueOnce(view('stopped'))
          .mockResolvedValueOnce(view(undefined, 'cancelled'))
        fireEvent.click(button('Stop workflow'))
        await settle()
        expect(local.mock.calls.map(([method]) => method)).toEqual(['tasks.get', 'tasks.cancel'])
      }
      expect(remote).not.toHaveBeenCalled()
    } finally {
      cleanup()
      forgetSession(sessionId)
      refresh.resolve(page(2))
    }
  },
)

it('checks the live session again if it starts running during tasks.get', async () => {
  useTasksStore.getState().receive(view('stopped'), null)
  const { rerender } = render(tray())
  fireEvent.click(button('Keep going'))
  act(() => snapshot(false, 'ready', 'running'))
  rerender(tray('running'))
  await act(async () => reply.resolve(view('stopped')))
  expect(local.mock.calls).toEqual([['tasks.get', { taskId }]])
  expect(row()).toBeNull()
})

it('stops immediately when the row already asks about the whole workflow', async () => {
  useTasksStore.getState().receive(view('stopped'), null)
  local.mockResolvedValueOnce(view('stopped'))
  render(tray())
  fireEvent.click(button('Stop workflow'))
  fireEvent.click(button('Stop workflow'))
  fireEvent.click(button('Keep going'))
  await settle()
  expect(local.mock.calls).toEqual([
    ['tasks.get', { taskId }],
    ['tasks.cancel', { taskId }],
  ])
  await act(async () => reply.resolve(view(undefined, 'cancelled')))
  expect(useTasksStore.getState().summaries[taskId]?.status).toBe('cancelled')
  expect(row()?.getAttribute('data-workflow-tray')).toBe('cancelled')
})

it.each(['stopped', 'talking'] as const)(
  'sends one stop when its session is left and opened again meanwhile (%s)',
  async (held) => {
    useTasksStore.getState().receive(view(held), null)
    local.mockResolvedValueOnce(view(held))
    const first = render(tray())
    fireEvent.click(button('Stop workflow'))
    if (held === 'talking') {
      const dialog = await screen.findByRole('alertdialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stop workflow' }))
    }
    await settle()
    first.unmount()
    render(tray())
    expect(button('Stop workflow').disabled && button('Keep going').disabled).toBe(true)
    fireEvent.click(button('Stop workflow'))
    await settle()
    expect(local.mock.calls.map(([method]) => method)).toEqual(['tasks.get', 'tasks.cancel'])
    await act(async () => reply.reject(new Error('Could not stop')))
    expect(button('Stop workflow').disabled || button('Keep going').disabled).toBe(false)
  },
)

it('lets go of a stop when its computer disconnects, not when the step moves on', async () => {
  const session = useSessionsStore.getState().byId[sessionId]!
  useSessionsStore.getState().upsert({ ...session, task: null })
  const task = { ...view('stopped'), projectPath: onHost(owner, '/work') }
  useTasksStore.getState().receive(task, owner)
  const old = Promise.withResolvers<TaskView>()
  remote.mockReturnValueOnce(old.promise)
  render(tray())
  const stop = () => button('Stop workflow')
  fireEvent.click(stop())
  expect(stop().disabled).toBe(true)
  act(() => tasksHostClosed(owner, true))
  expect(stop().disabled).toBe(false)

  // The press let go of neither goes on nor frees the one after it.
  fireEvent.click(stop())
  await act(async () => old.resolve(task))
  expect(stop().disabled).toBe(true)
  expect(remote.mock.calls.map(([, method]) => method)).toEqual(['tasks.get', 'tasks.get'])

  const moved = view('stopped')
  moved.steps[0]!.rounds = moved.rounds[0]!.n = 2
  moved.rounds[0]!.id = 'next'
  const next = { ...moved, projectPath: task.projectPath, updatedAt: 2 }
  act(() => useTasksStore.getState().receive(next, owner))
  expect(stop().disabled).toBe(true)
  await act(async () => reply.reject(new Error('Could not stop')))
  expect(stop().disabled).toBe(false)
})

it.each(['stopped', 'talking'] as const)(
  'locks the stop of the whole workflow while one is on its way (%s)',
  async (held) => {
    const otherId = sessionKey(worker, 'other')
    const session = useSessionsStore.getState().byId[sessionId]!
    const otherRef = { ...ref, stepId: 'build', roundId: 'build-round' }
    useSessionsStore.getState().upsert({ ...session, id: otherId, task: otherRef })
    const task = view(held)
    task.steps.push({ ...task.steps[0]!, id: 'build', name: 'Build', sessionId: otherId })
    task.rounds.push({
      ...task.rounds[0]!,
      id: 'build-round',
      stepId: 'build',
      sessionId: otherId,
    })
    useTasksStore.getState().receive(task, null)
    local.mockResolvedValueOnce(task)
    const shown = render(tray())
    fireEvent.click(button('Stop workflow'))
    if (held === 'talking') {
      const dialog = await screen.findByRole('alertdialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stop workflow' }))
    }
    await settle()
    const sent = ['tasks.get', 'tasks.cancel']
    expect(local.mock.calls.map(([method]) => method)).toEqual(sent)

    shown.rerender(tray('ready', otherId))
    expect(row()?.textContent).toContain('Build')
    expect(button('Stop workflow').disabled).toBe(true)
    fireEvent.click(button('Stop workflow'))
    // A confirmation opened elsewhere before the stop was sent sends no second one.
    const elsewhere = render(<CancelTaskDialog task={task} open onOpenChange={() => {}} />)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop workflow' }))
    await settle()
    expect(local.mock.calls.map(([method]) => method)).toEqual(sent)
    elsewhere.unmount()

    await act(async () => reply.reject(new Error('Could not stop')))
    expect(button('Stop workflow').disabled).toBe(false)
    shown.rerender(tray())
    expect(row()?.textContent).toContain('Check')
    expect(button('Stop workflow').disabled).toBe(false)
  },
)

it('lets go of a stop once the whole workflow is seen to have stopped', async () => {
  useTasksStore.getState().receive(view('stopped'), null)
  local.mockResolvedValueOnce(view('stopped'))
  render(tray())
  fireEvent.click(button('Stop workflow'))
  await settle()
  expect(taskId in useTasksStore.getState().stepActions).toBe(true)
  act(() =>
    useTasksStore.getState().receive({ ...view(undefined, 'cancelled'), updatedAt: 2 }, null),
  )
  expect(useTasksStore.getState().stepActions).toEqual({})
  await act(async () => reply.resolve(view(undefined, 'cancelled')))
})

it('names the step the stop was asked from when two steps wait', async () => {
  const task = { ...view('talking'), from: { sessionId: 'finished' } } as TaskView
  const other = { ...task.steps[0]!, id: 'build', name: 'Build', sessionId: 'other' }
  other.state = 'running'
  task.steps.unshift(other)
  useTasksStore.getState().receive(task, null)
  useTasksStore.setState({ views: {} })
  render(tray())
  fireEvent.click(button('Stop workflow'))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('Check')
  expect(dialog.textContent).not.toContain('Build')
})

it('confirms a stop while talking, then blocks retry until cancellation settles', async () => {
  useTasksStore.getState().receive(view('talking'), null)
  local.mockResolvedValueOnce(view('talking'))
  render(tray())
  const retry = button('Keep going')
  const stop = button('Stop workflow')
  fireEvent.click(stop)
  expect(local).not.toHaveBeenCalled()
  const dialog = await screen.findByRole('alertdialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Stop workflow' }))
  fireEvent.click(retry)
  await settle()
  expect(local.mock.calls).toEqual([
    ['tasks.get', { taskId }],
    ['tasks.cancel', { taskId }],
  ])
  expect(stop.disabled && retry.disabled).toBe(true)
  await act(async () => reply.reject(new Error('Could not stop')))
  expect(notifications.toast).toHaveBeenCalledWith('Could not stop')
  expect(stop.disabled || retry.disabled).toBe(false)
})
