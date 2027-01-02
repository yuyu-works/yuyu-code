import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { getTaskStepDraft } from '@shared/task-workbench'
import type { ToolEntry } from '@shared/thread'
import type { RoundView, TaskNeed, TaskView, WorkflowStep } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { CommandLogsDialog } from '@renderer/features/board/command-logs-dialog'
import {
  collectSessionCommandRuns,
  type SessionCommandRun,
} from '@renderer/features/board/command-runs-model'
import { NARROW_WINDOW } from '@renderer/features/shell/narrow'
import { TaskRow } from '@renderer/features/sidebar/task-row'
import TaskPage from '@renderer/features/tasks/task-page'
import { TaskInspector } from '@renderer/features/tasks/task-inspector'
import * as rpc from '@renderer/lib/host'
import { learnTaskHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import { useHostsStore } from '@renderer/stores/hosts'
import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore, type Replica } from '@renderer/stores/threads'
import trayCss from '../styles/affect/tray.css?raw'
import workflowCss from '../features/tasks/workflow-page.css?raw'
import { mountGuard, seedStores, settle } from './fixtures'

const requests: {
  method: string
  hostId: string | null
  params: unknown
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}[] = []
const copies: { text: string; end: (copied: boolean) => void }[] = []

const { kettu } = window
/** Hold workflow actions and log reads until the test answers. */
function takeCompletions() {
  const request = (method: string, params: unknown, hostId: string | null = null) => {
    if (method === 'attachments.add') return Promise.resolve({ id: 'image', mimeType: 'image/png' })
    const held = ['tasks.completeStep', 'tasks.retriggerStep', 'sessions.entry', 'sessions.queue']
    return held.includes(method)
      ? new Promise((resolve, reject) => requests.push({ method, hostId, params, resolve, reject }))
      : kettu.agents.request(method as never, params as never)
  }
  const agents = new Proxy(kettu.agents, {
    get: (target, key) => (key === 'request' ? request : Reflect.get(target, key)),
  })
  const remote = (id: string, method: string, params: unknown) => request(method, params, id)
  const hosts = new Proxy(kettu.hosts, {
    get: (target, key) => (key === 'request' ? remote : Reflect.get(target, key)),
  })
  const patched = new Proxy(kettu, {
    get: (target, key) => {
      if (key === 'hosts') return hosts
      return key === 'agents' ? agents : Reflect.get(target, key)
    },
  })
  Object.defineProperty(window, 'kettu', { value: patched, configurable: true })
}

/** A made-up clipboard, so the computer's own is left alone. */
function takeCopies() {
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(
    (text) =>
      new Promise((resolve, reject) =>
        copies.push({ text, end: (copied) => (copied ? resolve() : reject(new Error('denied'))) }),
      ),
  )
  Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
}

let guard: ReturnType<typeof mountGuard>

beforeEach(async () => {
  requests.length = 0
  copies.length = 0
  applyLanguage('en')
  seedStores()
  await settle()
  takeCompletions()
  takeCopies()
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  guard.restore()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('completing one of two parallel steps (#9813)', () => {
  const step = (id: string, name: string) =>
    ({
      id,
      name,
      mode: 'collab',
      prompt: name,
      by: 'agent',
      handIn: 'note',
      outcomes: [{ name: 'Done', to: [] }],
      youReview: false,
      hint: null,
      reviewOf: [],
      tools: {},
    }) as unknown as WorkflowStep
  const round = (stepId: string) =>
    ({
      id: `round-${stepId}`,
      stepId,
      n: 1,
      state: 'working',
      by: null,
      pickedBy: 'auto',
      reason: null,
      sessionId: null,
      branch: null,
      queuedAt: 1,
      startedAt: 1,
      endedAt: null,
      outcome: null,
      note: null,
      document: null,
      sentBack: null,
      stuck: null,
      asking: false,
      merge: null,
    }) as unknown as RoundView
  const taskOf = (id: string, steps = [step('front', 'Frontend'), step('back', 'Backend')]) => {
    return {
      id,
      projectPath: '/Users/me/code/app',
      title: 'Task',
      workflowId: 'w',
      workflowName: 'W',
      status: 'running',
      end: null,
      steps: steps.map((item) => ({
        id: item.id,
        name: item.name,
        state: 'running',
        rounds: 1,
        agentId: null,
        sessionId: null,
        startedAt: 1,
        endedAt: null,
      })),
      at: 1,
      createdAt: 1,
      text: '',
      workflow: { format: 2, name: 'W', description: '', locales: {}, sendBackLimit: 3, steps },
      pins: {},
      notes: [],
      rounds: steps.map((item) => round(item.id)),
      waiting: [],
      arrows: [],
      needs: [],
      from: null,
    } as unknown as TaskView
  }
  afterEach(() => {
    for (const status of ['done', 'cancelled', 'running']) {
      useTasksStore.getState().removed(`rerun-${status}`)
      learnTaskHost(`rerun-${status}`, null)
    }
    useHostsStore.setState({ status: null, kept: [] })
  })

  function openTask(
    status: 'done' | 'cancelled' | 'running',
    hostId: string | null = null,
    online = true,
  ) {
    const view = taskOf(`rerun-${status}`)
    view.status = status
    view.end = status === 'done' ? 'done' : null
    view.agents = []
    view.steps[0]!.state = 'done'
    view.rounds[0]!.state = 'done'
    if (status === 'running') {
      view.rounds[1]!.sessionId = 'pinned'
    } else {
      view.steps[1]!.state = status === 'done' ? 'done' : 'not_reached'
      view.rounds[1]!.state = status === 'done' ? 'done' : 'stopped'
    }
    if (hostId) {
      view.projectPath = onHost(hostId, view.projectPath)
      useHostsStore.setState({
        status: null,
        kept: [
          {
            id: hostId,
            name: 'Studio',
            version: '0.2.17',
            platform: 'darwin',
            lastOnlineAt: 1,
            connection: online ? { state: 'online', peer: true } : { state: 'offline' },
          },
        ],
      })
    }
    useTasksStore.getState().receive(view, hostId)
    render(
      <TooltipProvider>
        <TaskPage taskId={view.id} flow={false} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    return view
  }

  it('keeps the attachment action and full rerun hint readable on a finished task', () => {
    openTask('done')
    const tray = document.querySelector<HTMLElement>('.k-wfp__foot .kettu-tray')!
    const attach = within(tray).getByRole('button', { name: 'Attach image or file' })
    const hint = within(tray).getByText(/Reruns .*Backend.*refreshes downstream steps/)
    const style = document.createElement('style')
    style.textContent = [trayCss, workflowCss].join('\n')
    document.head.append(style)
    onTestFinished(() => style.remove())

    expect.soft(getComputedStyle(tray).height).toBe('auto')
    expect.soft(getComputedStyle(tray).flexWrap).toBe('wrap')
    expect.soft(getComputedStyle(attach).flexShrink).toBe('0')
    expect.soft(hint.classList.contains('truncate')).toBe(false)
    expect.soft(getComputedStyle(hint).whiteSpace).toBe('normal')
    expect.soft(getComputedStyle(hint).overflowWrap).toBe('anywhere')
  })

  it.each(['new round', 'host', 'step host', 'held', 'merged attachment'])(
    'keeps a task page draft after a change during upload (%s)',
    async (change) => {
      const view = openTask('done')
      const tasks = useTasksStore.getState()
      const image = { kind: 'image', name: 'screen.png', mimeType: 'image/png' } as const
      const file = new File(['image'], image.name, { type: image.mimeType })
      act(() => {
        tasks.setStepDraftText(view.id, 'back', 'Check this')
        tasks.setStepDraftAttachments(view.id, 'back', [{ id: 'first', attachment: image, file }])
      })
      const upload = Promise.withResolvers<never>()
      const request = vi.spyOn(rpc, 'hostAt').mockReturnValueOnce(upload.promise)
      fireEvent.click(screen.getByRole('button', { name: 'Retrigger with input' }))
      await settle()
      expect(request).toHaveBeenCalledExactlyOnceWith(null, 'attachments.add', expect.anything())
      const next = structuredClone(view)
      next.steps[1]!.rounds++
      next.rounds[1]!.n++
      next.rounds[1]!.id = 'back-2'
      if (change === 'merged attachment') {
        const unsubscribe = useTasksStore.subscribe((state, prior) => {
          if (state.stepDrafts === prior.stepDrafts) return
          unsubscribe()
          tasks.receive(next, null)
        })
        onTestFinished(unsubscribe)
      } else if (change === 'step host' || change === 'held') {
        const detail = structuredClone(view)
        if (change === 'step host') detail.rounds[1]!.hostId = 'b'.repeat(32)
        else detail.rounds[1]!.heldByUser = 'talking'
        act(() => tasks.receive(detail, null))
      } else if (change === 'host') {
        act(() => tasks.receive(view, 'b'.repeat(32)))
      } else {
        act(() => tasks.receive(next, null))
      }
      upload.resolve({ id: change, mimeType: image.mimeType } as never)
      await settle()
      expect(requests).toHaveLength(0)
      expect(getTaskStepDraft(useTasksStore.getState().stepDrafts, view.id, 'back')).toMatchObject({
        text: 'Check this',
        attachments: [{ id: 'first', attachment: image }],
      })
    },
  )

  const overlayButton = (selector: string, text: string) =>
    [...document.querySelectorAll(selector), ...queryProtectedOverlayLayers(selector)].find(
      (button) => button.textContent?.trim() === text,
    )
  const stopConfirmation = () =>
    overlayButton('[data-slot="alert-dialog-content"]:not([data-closed]) button', 'Stop workflow')

  async function openStop(view: TaskView, source: string) {
    if (source === 'sidebar') {
      function Row() {
        const task = useTasksStore((state) => state.summaries[view.id])
        return task && <TaskRow task={task} />
      }
      render(
        <TooltipProvider>
          <Row />
        </TooltipProvider>,
        guard.rootOptions,
      )
      fireEvent.contextMenu(document.querySelector('[data-task-id="rerun-running"]')!, {
        button: 2,
      })
      await settle()
      fireEvent.click(overlayButton('[role="menuitem"]', 'Stop workflow…')!)
    } else {
      fireEvent.click(screen.getByTitle('Stop workflow'))
    }
    await settle()
    expect(stopConfirmation()).toBeDefined()
  }

  it.each(['page', 'sidebar', 'session'])(
    'keeps Stop through normal progress (%s)',
    async (source) => {
      const view = structuredClone(openTask('running'))
      view.from = { sessionId: 'running' }
      const next = structuredClone(view)
      next.steps[1]!.sessionId = 'pinned'
      view.steps[1]!.startedAt = null
      if (source === 'session') {
        view.rounds[1]!.sessionId = null
      } else {
        view.steps[0]!.state = 'running'
        view.rounds[0]!.state = 'working'
        view.steps[1]!.state = 'not_reached'
        view.steps[1]!.rounds = 0
        view.rounds.pop()
      }
      act(() => useTasksStore.getState().receive(view, null))
      await openStop(view, source)
      act(() => useTasksStore.getState().receive(next, null))
      await settle()
      const confirm = stopConfirmation()!
      expect(confirm.closest('[data-slot="alert-dialog-content"]')?.textContent).toContain(
        'Backend',
      )
      const cancel = vi.spyOn(rpc, 'host').mockResolvedValue(next)
      fireEvent.click(confirm)
      await settle()
      expect(cancel).toHaveBeenCalledWith('tasks.cancel', { taskId: view.id })
    },
  )

  it.each(['page', 'sidebar'])(
    'locks Stop on the %s while a stop is on its way',
    async (source) => {
      const view = openTask('running')
      await openStop(view, source)
      const reply = Promise.withResolvers<never>()
      const request = vi
        .spyOn(rpc, 'host')
        .mockImplementation((method) =>
          method === 'tasks.cancel' ? reply.promise : Promise.resolve(view as never),
        )
      const stops = () => request.mock.calls.filter(([method]) => method === 'tasks.cancel')
      fireEvent.click(stopConfirmation()!)
      await settle()
      expect(stops()).toHaveLength(1)

      if (source === 'sidebar') {
        fireEvent.contextMenu(document.querySelector(`[data-task-id="${view.id}"]`)!, { button: 2 })
        await settle()
      }
      const entry = () =>
        source === 'sidebar'
          ? overlayButton('[role="menuitem"]:not([data-closed] *)', 'Stop workflow…')!
          : screen.getByTitle('Stop workflow')
      const locked = () => entry().matches(':disabled, [aria-disabled="true"]')
      expect(locked()).toBe(true)
      fireEvent.click(entry())
      await settle()
      expect(stopConfirmation()).toBeUndefined()
      expect(stops()).toHaveLength(1)

      await act(async () => reply.reject(new Error('Could not stop')))
      await settle()
      expect(locked()).toBe(false)
    },
  )

  it.each(['page', 'sidebar'])('dismisses a stale Stop confirmation on the %s', async (source) => {
    const view = openTask('running')
    await openStop(view, source)
    const next = structuredClone(view)
    next.steps[1]!.rounds++
    act(() => useTasksStore.getState().receive(next, null))
    await settle()
    expect(stopConfirmation()).toBeUndefined()
    const cancel = vi.spyOn(rpc, 'host').mockResolvedValue(next)
    fireEvent.click(screen.getByTitle('Stop workflow'))
    await settle()
    fireEvent.click(stopConfirmation()!)
    await settle()
    expect(cancel).toHaveBeenCalledWith('tasks.cancel', { taskId: view.id })
  })

  it('rechecks the Stop target before React renders a new round', async () => {
    const view = openTask('running')
    fireEvent.click(screen.getByTitle('Stop workflow'))
    await settle()
    const confirm = stopConfirmation()!
    const next = structuredClone(view)
    next.steps[1]!.rounds++
    const cancel = vi.spyOn(rpc, 'host').mockResolvedValue(next)
    act(() => {
      useTasksStore.getState().receive(next, null)
      fireEvent.click(confirm)
    })
    await settle()
    expect(cancel).not.toHaveBeenCalledWith('tasks.cancel', expect.anything())
  })

  it.each(['host', 'offline', 'done'])('closes Stop when the task changes (%s)', async (change) => {
    const view = openTask('running', pairedHost)
    fireEvent.click(screen.getByTitle('Stop workflow'))
    await settle()
    expect(stopConfirmation()).toBeDefined()
    act(() => {
      if (change === 'host') useTasksStore.getState().receive(view, null)
      else if (change === 'done')
        useTasksStore.getState().receive({ ...view, status: 'done' }, pairedHost)
      else
        useHostsStore.setState((s) => ({
          kept: s.kept.map((host) => ({ ...host, connection: { state: 'offline' } })),
        }))
    })
    await settle()
    expect(stopConfirmation()).toBeUndefined()
  })

  const pairedHost = 'a'.repeat(32)
  it.each([
    ['done', null],
    ['cancelled', pairedHost],
  ] as const)(
    'reruns the selected step of a %s workflow once with text and an image',
    async (status, hostId) => {
      const view = openTask(status, hostId)
      if (status === 'cancelled') {
        expect(document.querySelector('.k-wfp__foot')).toBeNull()
      }
      fireEvent.click(screen.getByRole('button', { name: /Backend/ }))
      fireEvent.click(screen.getByRole('button', { name: /Run this step again/ }))
      const input = screen.getByRole('textbox', { name: /retrigger.*Backend/ })
      fireEvent.change(input, { target: { value: 'Use this image' } })
      const image = new File(['image'], 'sample.png', { type: 'image/png' })
      fireEvent.change(document.querySelector('input[type="file"]')!, {
        target: { files: [image] },
      })
      await screen.findByText('sample.png')
      const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Retrigger with input' })
      await act(async () => fireEvent.click(send))
      expect(send.disabled).toBe(true)
      fireEvent.click(send)
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        hostId,
        method: 'tasks.retriggerStep',
        params: {
          taskId: view.id,
          stepId: 'back',
          text: 'Use this image',
          attachments: [{ kind: 'image', name: 'sample.png', attachmentId: 'image' }],
          requestId: expect.any(String),
        },
      })
      await act(async () => requests[0]!.resolve(view))
      guard.expectNoCrash('TaskPage')
    },
  )

  it('keeps a completed step read-only while the paired host is offline', () => {
    openTask('done', pairedHost, false)
    const step = screen.getByRole<HTMLButtonElement>('button', { name: /Backend/ })
    expect(step.disabled).toBe(true)
    fireEvent.click(step)
    expect(screen.queryByRole('button', { name: /Run this step again/ })).toBeNull()
    expect(screen.queryByRole('textbox', { name: /retrigger/ })).toBeNull()
    expect(requests).toHaveLength(0)
  })

  it('keeps the selected step reachable above a narrow workflow page during a retry', async () => {
    const match = window.matchMedia.bind(window)
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const media = match(query)
      if (query === NARROW_WINDOW) Object.defineProperty(media, 'matches', { value: true })
      return media
    })
    const view = openTask('running')
    fireEvent.click(screen.getByRole('button', { name: /Frontend/ }))
    const redo = screen.getByRole('button', { name: /Run this step again/ })
    const cover = redo.closest('.absolute.inset-0')
    expect(cover).not.toBeNull()
    fireEvent.click(redo)
    expect(cover!.isConnected).toBe(false)
    expect(screen.queryByLabelText('Task context inspector')).toBeNull()
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /retrigger.*Frontend/ })
    input.focus()
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'One more change' } })
    const send = screen.getByRole('button', { name: 'Retrigger with input' })
    fireEvent.click(send)
    expect(requests).toHaveLength(1)
    await act(async () => requests[0]!.reject(new Error('Try again')))
    expect(input.value).toBe('One more change')
    fireEvent.click(send)
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request).toMatchObject({
        method: 'tasks.retriggerStep',
        params: { taskId: view.id, stepId: 'front', text: 'One more change' },
      })
    }
    await act(async () => requests[1]!.resolve(view))
    guard.expectNoCrash('TaskPage')
  })

  const panel = (view: TaskView, stepId: string, tab: 'step' | 'needs' = 'step') => (
    <TooltipProvider>
      <TaskInspector
        view={view}
        selectedStepId={stepId}
        tab={tab}
        onTabChange={() => {}}
        onClose={() => {}}
        source={{ kind: 'none' }}
        redoing={false}
        onRedo={() => {}}
        overlay={false}
      />
    </TooltipProvider>
  )
  const field = () => screen.getByPlaceholderText<HTMLInputElement>(/handoff|note/i)
  const complete = () => screen.getByRole<HTMLButtonElement>('button', { name: /complete/i })

  it('spaces Chinese review titles only at the boundary with a Latin step name or number', async () => {
    await applyLanguage('zh-CN')
    const steps = ['Web', '网页', '前端v2'].map((name, i) => ({
      ...step(`part-${i}`, name),
      youReview: true,
    }))
    const view = taskOf('review-titles', steps)
    view.rounds = view.rounds.map<RoundView>((item) => ({ ...item, state: 'reviewing' }))
    view.needs = view.rounds.map<TaskNeed>(({ id, stepId }) => ({
      kind: 'review',
      stepId,
      roundId: id,
    }))
    render(panel(view, 'part-0', 'needs'), guard.rootOptions)
    await settle()
    guard.expectNoCrash('TaskInspector')
    const titles = queryProtectedOverlayLayers('.ui-apc__title').map((el) => el.textContent)
    expect(titles).toEqual(
      expect.arrayContaining(['Web 在等你审阅', '网页在等你审阅', '前端v2 在等你审阅']),
    )
  })

  it('sends no note typed for the other step, and keeps that one', async () => {
    const view = taskOf('parallel')
    const { rerender } = render(panel(view, 'front'), guard.rootOptions)
    fireEvent.change(field(), { target: { value: 'Frontend only' } })
    rerender(panel(view, 'back'))
    expect(field().value).toBe('')
    fireEvent.click(complete())
    expect(requests.map((r) => r.params)).toEqual([
      { taskId: 'parallel', stepId: 'back', roundId: 'round-back', outcome: 'Done' },
    ])
    rerender(panel(view, 'front'))
    expect(field().value).toBe('Frontend only')
    guard.expectNoCrash('TaskInspector')
  })

  it("keeps each step's busy state and error to itself, and drops a sent note", async () => {
    const view = taskOf('states')
    const { rerender } = render(panel(view, 'front'), guard.rootOptions)
    fireEvent.change(field(), { target: { value: 'Mine' } })
    fireEvent.click(complete())
    expect(complete().disabled).toBe(true)
    rerender(panel(view, 'back'))
    expect(complete().disabled).toBe(false)
    await act(async () => requests[0]!.reject(new Error('host went away')))
    expect(screen.queryByText(/host went away/)).toBeNull()
    rerender(panel(view, 'front'))
    expect(screen.queryByText(/host went away/)).not.toBeNull()
    expect(field().value).toBe('Mine')
    fireEvent.click(complete())
    await act(async () => requests[1]!.resolve(view))
    expect(field().value).toBe('')
  })
})

describe('copying from one of several command runs (#9824)', () => {
  const run = (id: string) =>
    ({
      id,
      title: `Build ${id}`,
      command: `build ${id}`,
      kind: 'shell',
      status: 'completed',
      exitCode: 0,
      startedAt: 1,
      endedAt: 2,
      durationMs: 1,
      stopCapability: 'none',
      outputReadable: false,
      entryOutput: `bundle-${id}.js`,
      summary: null,
      isSchedule: false,
      isBackground: false,
      seq: 1,
    }) as unknown as SessionCommandRun
  const runs = [run('A'), run('B')]
  const dialog = (openRunId: string) => (
    <TooltipProvider>
      <CommandLogsDialog
        sessionId="running"
        runs={runs}
        openRunId={openRunId}
        onOpenChange={() => {}}
        onSelectRun={() => {}}
      />
    </TooltipProvider>
  )
  const press = (name: RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0]!)
  const end = (index: number, copied: boolean) => act(async () => copies[index]!.end(copied))

  it.each([/^copy log$|^copy$/i, /copy command/i])(
    'says so for that run alone: %s',
    async (name) => {
      const { rerender } = render(dialog('A'), guard.rootOptions)
      await settle()
      press(name)
      await end(0, true)
      expect(screen.getAllByText('Copied')).toHaveLength(1)
      rerender(dialog('B'))
      expect(screen.queryByText('Copied')).toBeNull()
    },
  )

  it('changes nothing in another run when a copy ends late or fails', async () => {
    const { rerender } = render(dialog('A'), guard.rootOptions)
    await settle()
    press(/copy command/i)
    rerender(dialog('B'))
    await end(0, true)
    expect(screen.queryByText('Copied')).toBeNull()
    press(/copy command/i)
    await end(1, false)
    expect(screen.queryByText('Copied')).toBeNull()
    expect(copies.map((copy) => copy.text)).toEqual(['build A', 'build B'])
  })
})

describe('the output of a command that came as a digest (#10506)', () => {
  const SESSION = 'digested'
  const digested = {
    id: 'call-1',
    kind: 'tool',
    toolKind: 'execute',
    title: 'pnpm test',
    status: 'completed',
    rawInput: 'pnpm test',
    locations: [],
    permission: null,
    content: [{ type: 'digest', of: 'markdown', size: 4096, lines: 100 }],
  } as unknown as ToolEntry
  const whole = (markdown: string) => ({ ...digested, content: [{ type: 'markdown', markdown }] })

  function Panel() {
    const entry = useThreadsStore((s) => s.replicas[SESSION]?.state?.byId['call-1'])
    const runs = collectSessionCommandRuns({
      sessionId: SESSION,
      backgroundTasks: [],
      thread: { order: ['call-1'], byId: { 'call-1': entry! } },
      projectPath: '/repo',
      harness: 'claude-code',
    })
    return (
      <TooltipProvider>
        <CommandLogsDialog
          sessionId={SESSION}
          runs={runs}
          openRunId="call-1"
          onOpenChange={() => {}}
          onSelectRun={() => {}}
        />
      </TooltipProvider>
    )
  }

  beforeEach(() => {
    const replica = { state: { session: {}, order: ['call-1'], byId: { 'call-1': digested } } }
    useThreadsStore.setState({ replicas: { [SESSION]: replica as unknown as Replica } })
  })

  it('is read whole, says so meanwhile, and gives the reason when that fails', async () => {
    render(<Panel />, guard.rootOptions)
    await settle()
    expect(requests.map((request) => request.params)).toEqual([
      { sessionId: SESSION, entryId: 'call-1' },
    ])
    expect(screen.queryByText('Loading output...')).not.toBeNull()
    expect(screen.queryByText(/has not produced any captured output/)).toBeNull()

    await act(async () => requests[0]!.reject(new Error('computer is offline')))
    expect(screen.queryByText(/computer is offline/)).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await act(async () => requests[1]!.resolve(whole('149 tests passed')))
    expect(screen.queryAllByText('149 tests passed')).not.toHaveLength(0)
  })

  it('is said to be missing only once the whole of it is empty', async () => {
    render(<Panel />, guard.rootOptions)
    await settle()
    await act(async () => requests[0]!.resolve(whole('')))
    expect(screen.queryByText(/has not produced any captured output/)).not.toBeNull()
  })
})
