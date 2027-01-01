import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionKey } from '@shared/session-keys'
import type { SessionView } from '@shared/thread'
import type { HeldByUser, TaskView } from '@shared/workflow'
import * as notifications from '@renderer/components/ui/toast'
import { ComposerTray } from '@renderer/features/session/composer-tray'
import { learnTaskHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const taskId = 'tray-task'
const stepId = 'check'
const sessionId = sessionKey('worker', 'pinned')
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
    steps: [{ id: stepId, name: 'Check', sessionId, rounds: 1, heldByUser, hostId: 'worker' }],
    rounds: [
      { id: ref.roundId, stepId, sessionId, state: 'working', heldByUser, hostId: 'worker' },
    ],
    updatedAt: 1,
  } as unknown as TaskView
}

function tray(status: SessionView['status'] = 'ready') {
  return (
    <ComposerTray
      session={{ id: sessionId, status } as SessionView}
      agentId="codex"
      hostId="worker"
      computerView={null}
      showBackground={false}
    />
  )
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const row = () => document.querySelector('[data-section="workflow"]')

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  await settle()
  const session = useSessionsStore.getState().byId.pinned!
  useSessionsStore.getState().upsert({
    ...session,
    id: sessionId,
    projectPath: onHost('worker', session.projectPath),
    task: ref,
  })
  useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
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
  const task = { ...view('talking'), projectPath: onHost('studio', '/work') }
  useTasksStore.getState().receive(task, 'studio')
  render(tray())
  const retry = button('Keep going')
  const stop = button('Stop workflow')
  fireEvent.click(retry)
  fireEvent.click(retry)
  fireEvent.click(stop)
  expect(retry.disabled && stop.disabled).toBe(true)
  expect(remote.mock.calls).toEqual([['studio', 'tasks.retry', { taskId, stepId }]])
  expect(local).not.toHaveBeenCalled()
  await act(async () => reply.reject(new Error('Could not resume')))
  expect(notifications.toast).toHaveBeenCalledWith('Could not resume')
  expect(retry.disabled || stop.disabled).toBe(false)
  remote.mockResolvedValueOnce(view())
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

it('stops immediately when the row already asks about the whole workflow', async () => {
  useTasksStore.getState().receive(view('stopped'), null)
  render(tray())
  fireEvent.click(button('Stop workflow'))
  fireEvent.click(button('Stop workflow'))
  fireEvent.click(button('Keep going'))
  expect(local.mock.calls).toEqual([['tasks.cancel', { taskId }]])
  await act(async () => reply.resolve(view(undefined, 'cancelled')))
  expect(useTasksStore.getState().summaries[taskId]?.status).toBe('cancelled')
  expect(row()?.getAttribute('data-workflow-tray')).toBe('cancelled')
})

it('confirms a stop while talking, then blocks retry until cancellation settles', async () => {
  useTasksStore.getState().receive(view('talking'), null)
  render(tray())
  const retry = button('Keep going')
  const stop = button('Stop workflow')
  fireEvent.click(stop)
  expect(local).not.toHaveBeenCalled()
  const dialog = await screen.findByRole('alertdialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Stop workflow' }))
  fireEvent.click(retry)
  expect(local.mock.calls).toEqual([['tasks.cancel', { taskId }]])
  expect(stop.disabled && retry.disabled).toBe(true)
  await act(async () => reply.reject(new Error('Could not stop')))
  expect(notifications.toast).toHaveBeenCalledWith('Could not stop')
  expect(stop.disabled || retry.disabled).toBe(false)
})
