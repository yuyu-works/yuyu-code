// Regression tests for #13010: prefilling pending retry userInput (text and attachments) in
// PersonCard so the user can review, edit, or explicitly clear it before choosing a branch.

import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskView } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { StepNeedCards } from '@renderer/features/tasks/needs'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useHostsStore } from '@renderer/stores/hosts'
import { useTasksStore } from '@renderer/stores/tasks'
import { seedStores, settle } from './fixtures'

let calls: { hostId: string | null; method: string; params: unknown }[] = []
let pending: Promise<TaskView> | undefined
let originalAgents: unknown
let originalHosts: unknown

function makeRetriedManualTaskView(options?: {
  text?: string | null
  choice?: string | null
  choices?: string[]
  projectPath?: string
  attachments?: { kind: 'file' | 'image'; name: string; path?: string; attachmentId?: string }[]
}): TaskView {
  const text = options?.text === undefined ? 'Use a blue header with white text.' : options.text
  const choice = options?.choice ?? null
  const attachments = options?.attachments ?? [
    { kind: 'file', name: 'spec.md', path: '/durable/spec.md', attachmentId: 'att-retry-1' },
  ]
  return {
    id: 't-13010',
    projectPath: options?.projectPath ?? '/Users/me/code/app',
    title: 'Brief task',
    workflowId: 'wf-brief',
    workflowName: 'Brief and work',
    status: 'running',
    end: null,
    workflow: {
      format: 2,
      name: 'Brief and work',
      steps: [
        {
          id: 'brief',
          name: 'Brief',
          mode: 'input',
          by: 'you',
          prompt: 'Provide brief instructions.',
          handIn: 'note',
          youReview: false,
          hint: null,
          reviewOf: [],
          tools: {},
          input: {
            required: false,
            allowAttachments: true,
            ...(options?.choices ? { choices: options.choices } : {}),
          },
          outcomes: [
            { name: 'Continue', to: ['work'] },
            { name: 'Skip', end: 'done' },
          ],
        },
        {
          id: 'work',
          name: 'Work',
          mode: 'auto',
          by: 'agent',
          prompt: 'Do work.',
          handIn: 'note',
          youReview: false,
          hint: null,
          reviewOf: [],
          tools: {},
          outcomes: [{ name: 'Done', end: 'done' }],
        },
      ],
    },
    steps: [
      { id: 'brief', name: 'Brief', state: 'needs_you' },
      { id: 'work', name: 'Work', state: 'pending' },
    ],
    rounds: [
      {
        id: 'round-2',
        stepId: 'brief',
        n: 2,
        state: 'person',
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
        userInput: {
          text,
          ...(choice ? { choice } : {}),
          at: 1,
          ...(attachments.length > 0 ? { attachments } : {}),
        },
      },
    ],
    needs: [{ kind: 'person', stepId: 'brief', roundId: 'round-2' }],
    notes: [],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as TaskView
}

beforeEach(() => {
  applyLanguage('en')
  calls = []
  pending = undefined
  const api = window.kettu as unknown as Record<string, unknown>
  originalAgents = api.agents
  originalHosts = api.hosts
  const handle = (hostId: string | null, method: string, params: unknown): Promise<unknown> => {
    calls.push({ hostId, method, params })
    if (method === 'tasks.triggerInput' || method === 'tasks.retry') {
      if (pending) return pending
      return Promise.resolve({ ...makeRetriedManualTaskView(), needs: [] })
    }
    return Promise.resolve({})
  }
  api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, key) =>
      key === 'request'
        ? (method: string, params: unknown) => handle(null, method, params)
        : () => () => {},
  })
  api.hosts = new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, key) =>
      key === 'request'
        ? (hostId: string, method: string, params: unknown) => handle(hostId, method, params)
        : () => () => {},
  })
  seedStores()
  useHostsStore.setState({ kept: [] })
  useTasksStore.setState({ needDrafts: {}, views: {}, summaries: {}, hosts: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  const api = window.kettu as unknown as Record<string, unknown>
  api.agents = originalAgents
  api.hosts = originalHosts
  useHostsStore.setState({ kept: [] })
  useTasksStore.setState({ needDrafts: {}, views: {}, summaries: {}, hosts: {} })
})

// yuyu: the person card is protected. Scope the retry controls to its own surface.
function retryCard() {
  const root = getProtectedOverlayRoots().find((surface) => surface.querySelector('textarea'))
  if (!root) throw new Error('Missing protected retry card')
  return within(root as HTMLElement)
}

it.each([null, 'Check the new log', ''])(
  'shows an unsent retry note and honors edit %j',
  async (edit) => {
    const view = makeRetriedManualTaskView({ attachments: [] })
    const retryNote = 'Check the offline cache first'
    const stuck = { reason: 'no_report' as const, detail: null }
    const round = { ...view.rounds[0]!, stepId: 'work', state: 'stuck' as const, stuck }
    view.rounds = [round]
    view.needs = [{ kind: 'stuck', stepId: 'work', roundId: round.id, ...stuck, retryNote }]
    render(
      <TooltipProvider>
        <StepNeedCards view={view} stepId="work" />
      </TooltipProvider>,
    )
    await settle()
    const field = retryCard().getByRole<HTMLTextAreaElement>('textbox')
    expect(field.value).toBe(retryNote)
    if (edit !== null) fireEvent.change(field, { target: { value: edit } })
    expect(field.value).toBe(edit ?? retryNote)
    fireEvent.click(retryCard().getByRole('button', { name: 'Retry' }))
    await settle()
    expect(calls.filter((c) => c.method === 'tasks.retry')).toMatchObject([
      { params: { taskId: view.id, stepId: 'work', note: edit ?? retryNote } },
    ])
  },
)

describe('#13010 PersonCard prefills pending retry input for review, edit, or explicit clear', () => {
  it('keeps a pending step answer and the newer draft when returning to its card', async () => {
    const view = makeRetriedManualTaskView({ attachments: [] })
    const reply = Promise.withResolvers<TaskView>()
    pending = reply.promise
    const card = (
      <TooltipProvider>
        <StepNeedCards view={view} stepId="brief" />
      </TooltipProvider>
    )
    const first = render(card)
    await settle()
    const send = () => fireEvent.click(retryCard().getByRole('button', { name: 'Continue' }))
    send()
    first.unmount()
    render(card)
    await settle()
    const field = () => retryCard().getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(field(), { target: { value: 'New brief' } })
    send()
    await act(async () => reply.resolve(view))
    expect(calls.filter((call) => call.method === 'tasks.triggerInput')).toHaveLength(1)
    expect(field().value).toBe('New brief')
  })

  it('pauses the next step when the selected step changes in the overview', async () => {
    const view = makeRetriedManualTaskView({ attachments: [] })
    const first = view.workflow.steps[0]!
    view.workflow.steps = [first, { ...first, id: 'work' }]
    view.rounds.push({ ...view.rounds[0]!, id: 'round-3', stepId: 'work' })
    view.needs.push({ kind: 'person', stepId: 'work', roundId: 'round-3' })
    const overview = { inlineDocumentPreview: true, pauseOnShow: true }
    const card = (stepId: string) => (
      <TooltipProvider>
        <StepNeedCards view={view} stepId={stepId} {...overview} />
      </TooltipProvider>
    )
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const page = render(card('brief'))
    await settle()
    const send = () => fireEvent.click(retryCard().getByRole('button', { name: 'Continue' }))
    send()
    expect(calls.filter((call) => call.method === 'tasks.triggerInput')).toHaveLength(0)
    now.mockReturnValue(2000)
    page.rerender(card('work'))
    await settle()
    send()
    expect(calls.filter((call) => call.method === 'tasks.triggerInput')).toHaveLength(0)
    now.mockReturnValue(2000 + ANSWER_PAUSE_MS)
    send()
    await settle()
    expect(calls.filter((call) => call.method === 'tasks.triggerInput')).toHaveLength(1)
  })

  it('prefills retry text and attachment chip and submits them when choosing a branch', async () => {
    const view = makeRetriedManualTaskView()
    render(
      <TooltipProvider>
        <StepNeedCards view={view} stepId="brief" />
      </TooltipProvider>,
    )
    await settle()

    const card = retryCard()
    const textbox = card.getByRole<HTMLTextAreaElement>('textbox')
    expect(textbox.value).toBe('Use a blue header with white text.')
    expect(card.getByText('spec.md')).toBeTruthy()

    await act(async () => {
      fireEvent.click(card.getByRole('button', { name: 'Continue' }))
    })
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'tasks.triggerInput')).toBe(true),
    )

    const sentParams = calls.find((c) => c.method === 'tasks.triggerInput')?.params as {
      attachments?: Record<string, unknown>[]
    }
    expect(sentParams).toMatchObject({
      taskId: 't-13010',
      stepId: 'brief',
      roundId: 'round-2',
      outcome: 'Continue',
      text: 'Use a blue header with white text.',
      attachments: [{ kind: 'file', name: 'spec.md', path: '/durable/spec.md' }],
    })
    expect(sentParams.attachments).toHaveLength(1)
    expect('attachmentId' in sentParams.attachments![0]!).toBe(false)
  })

  it('lets the user explicitly clear prefilled text and remove preserved attachment without re-prefilling or calling attachments.remove', async () => {
    const view = makeRetriedManualTaskView()
    const rendered = render(
      <TooltipProvider>
        <StepNeedCards view={view} stepId="brief" />
      </TooltipProvider>,
    )
    await settle()

    const card = retryCard()
    const textbox = card.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(textbox, { target: { value: '' } })
    fireEvent.click(card.getByRole('button', { name: 'Remove spec.md' }))
    await settle()

    // Re-rendering the same round must NOT re-prefill the explicitly cleared text/attachment.
    rendered.rerender(
      <TooltipProvider>
        <StepNeedCards view={makeRetriedManualTaskView()} stepId="brief" />
      </TooltipProvider>,
    )
    await settle()
    expect(card.getByRole<HTMLTextAreaElement>('textbox').value).toBe('')
    expect(card.queryByText('spec.md')).toBeNull()
    expect(calls.filter((c) => c.method === 'attachments.remove')).toHaveLength(0)

    await act(async () => {
      fireEvent.click(card.getByRole('button', { name: 'Continue' }))
    })
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'tasks.triggerInput')).toBe(true),
    )

    expect(calls.find((c) => c.method === 'tasks.triggerInput')?.params).toMatchObject({
      taskId: 't-13010',
      stepId: 'brief',
      roundId: 'round-2',
      outcome: 'Continue',
      text: '',
      attachments: [],
    })
  })

  it('omits choice when clearing a prefilled choice on a host older than 0.2.19 (#2506)', async () => {
    const oldHostId = '11111111111111111111111111111111'
    const baseStatus = useHostsStore.getState().status!
    const existingHosts = baseStatus.hosts ?? []
    const templateHost = existingHosts[0]!
    useHostsStore.setState({
      status: {
        ...baseStatus,
        hosts: [...existingHosts, { ...templateHost, id: oldHostId, version: '0.2.18' }],
      },
    })
    useTasksStore.setState({ hosts: { 't-13010': oldHostId } })
    const view = makeRetriedManualTaskView({
      text: '',
      choice: 'Desktop',
      choices: ['Desktop', 'Mobile'],
      projectPath: onHost(oldHostId, '/Users/me/code/app'),
      attachments: [],
    })

    render(
      <TooltipProvider>
        <StepNeedCards view={view} stepId="brief" />
      </TooltipProvider>,
    )
    await settle()

    const card = retryCard()
    fireEvent.click(card.getByRole('button', { name: 'Desktop' }))
    await act(async () => {
      fireEvent.click(card.getByRole('button', { name: 'Continue' }))
    })
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'tasks.triggerInput')).toBe(true),
    )

    const call = calls.find((c) => c.method === 'tasks.triggerInput')!
    expect(call.hostId).toBe(oldHostId)
    const sentParams = call.params as Record<string, unknown>
    expect('choice' in sentParams).toBe(false)
  })

  it.each([
    { label: '0.2.19 remote host', hostId: '22222222222222222222222222222222', version: '0.2.19' },
    {
      label: 'unknown-version remote host',
      hostId: '33333333333333333333333333333333',
      version: '',
    },
    { label: 'local host', hostId: null, version: null },
  ])(
    'sends empty choice when clearing a prefilled choice on $label (#2506)',
    async ({ hostId, version }) => {
      if (hostId !== null) {
        const baseStatus = useHostsStore.getState().status!
        const existingHosts = baseStatus.hosts ?? []
        const templateHost = existingHosts[0]!
        useHostsStore.setState({
          status: {
            ...baseStatus,
            hosts: [...existingHosts, { ...templateHost, id: hostId, version: version ?? '' }],
          },
        })
        useTasksStore.setState({ hosts: { 't-13010': hostId } })
      }
      const view = makeRetriedManualTaskView({
        text: '',
        choice: 'Desktop',
        choices: ['Desktop', 'Mobile'],
        projectPath: hostId ? onHost(hostId, '/Users/me/code/app') : '/Users/me/code/app',
        attachments: [],
      })

      render(
        <TooltipProvider>
          <StepNeedCards view={view} stepId="brief" />
        </TooltipProvider>,
      )
      await settle()

      const card = retryCard()
      fireEvent.click(card.getByRole('button', { name: 'Desktop' }))
      await act(async () => {
        fireEvent.click(card.getByRole('button', { name: 'Continue' }))
      })
      await waitFor(() =>
        expect(calls.some((call) => call.method === 'tasks.triggerInput')).toBe(true),
      )

      const call = calls.find((c) => c.method === 'tasks.triggerInput')!
      expect(call.hostId).toBe(hostId)
      expect(call.params).toMatchObject({ choice: '' })
    },
  )
})
