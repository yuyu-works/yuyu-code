import { Children, isValidElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import type { SessionSummary } from '@shared/agent-host'
import type { BusySession } from '@shared/host-control'
import type { DecisionEntry, ThreadEntry, ToolEntry } from '@shared/thread'
import {
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import { useRevealStore } from '@renderer/stores/reveal'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useUpdatesStore } from '@renderer/stores/updates'
import { openSession } from '@renderer/stores/view'
import { RestartWaitNote } from './restart-wait-note'

// Read one snapshot of the real stores. The inbox already has the result of sessions.requests.
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  function bind<T>(init: StateCreator<T>) {
    const store = createStore(init)
    return Object.assign(<U>(select: (state: T) => U) => select(store.getState()), store)
  }
  return { create: <T>(init?: StateCreator<T>) => (init ? bind(init) : bind) }
})
vi.mock('zustand/react/shallow', () => ({ useShallow: <T>(selector: T) => selector }))
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useMemo: <T>(read: () => T) => read(),
  useState: <T>(init: () => T) => [init()],
  useEffect: vi.fn(),
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, { count }: { count: number }) => `${key} ${count}`,
  }),
}))
vi.mock('@renderer/app/history', () => ({ backTo: vi.fn() }))
vi.mock('@renderer/lib/platform', () => ({
  isWeb: false,
  platform: 'darwin',
  isMac: true,
  TITLE_ROW: 44,
}))
vi.mock('@renderer/stores/view', () => {
  const state = { main: { kind: 'overview' as const }, botManage: null }
  return {
    openSession: vi.fn(),
    useViewStore: Object.assign(<T>(selector: (s: typeof state) => T) => selector(state), {
      getState: () => state,
      subscribe: vi.fn(() => () => {}),
    }),
    NO_PROJECT_GROUP: 'no-project',
    PINNED_GROUP: 'pinned',
    THIS_COMPUTER: 'this-computer',
  }
})

function request(id: string, question?: string): ToolEntry {
  return {
    kind: 'tool',
    id,
    title: id,
    toolKind: 'read',
    status: 'pending',
    locations: [],
    content: [],
    permission: { requestId: id, options: [] },
    permissionResult: null,
    question,
  }
}

function session(
  id: string,
  entries: ThreadEntry[],
  overrides: Partial<SessionSummary> = {},
): BusySession {
  const summary: SessionSummary = {
    id,
    agentId: 'codex',
    projectPath: `/project/${id}`,
    scratch: false,
    title: id,
    origin: 'user',
    parentId: null,
    status: entries.length ? 'awaiting_permission' : 'running',
    attention: entries.length ? 'permission' : 'none',
    permissionCount: entries.length,
    turnStartedAt: 1,
    createdAt: 1,
    updatedAt: 2,
    routine: null,
    description: null,
    missing: false,
    branch: null,
    pr: null,
    cache: null,
    model: null,
    pinnedAt: null,
    archivedAt: null,
    acpSessionId: null,
    ...overrides,
  }
  useSessionsStore.setState(({ byId }) => ({ byId: { ...byId, [id]: summary } }))
  useInboxRequestsStore.getState().setBucket(id, {
    signature: id,
    entries,
    askedAt: Object.fromEntries(
      entries.map((entry, index) => [entry.id, summary.updatedAt + index]),
    ),
    suggestions: [],
    loaded: true,
    error: null,
  })
  return {
    sessionId: id,
    agentId: summary.agentId,
    title: id,
    turnStartedAt: summary.turnStartedAt ?? null,
    background: null,
  }
}

function clickRequest(sessions: BusySession[] | undefined, prompt: string, working = 0) {
  const onOpen = vi.fn()
  const note = RestartWaitNote({ children: 'waiting', sessions, onOpen })
  if (typeof note === 'string') throw new Error('Missing request link')
  const [button, remaining] = Children.toArray(note.props.children as ReactNode)
  if (
    !isValidElement<{ children: string; onClick: () => void }>(button) ||
    button.type !== 'button'
  ) {
    throw new Error('Missing request button')
  }
  expect(button.props.children).toBe(prompt)
  if (working) {
    expect(remaining).toMatchObject({ props: { children: `app.stillWorking ${working}` } })
  } else {
    expect(remaining).toBeUndefined()
  }
  expect(openSession).not.toHaveBeenCalled()
  button.props.onClick()
  expect(onOpen).toHaveBeenCalledOnce()
  expect(openSession).toHaveBeenCalledOnce()
}

function expectTarget(sessionId: string, entryId: string) {
  expect(openSession).toHaveBeenCalledWith(sessionId, `/project/${sessionId}`)
  expect(useRevealStore.getState().target).toMatchObject({ sessionId, entryId })
}

describe('RestartWaitNote (#193)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetInboxRequestsStore()
    useSessionsStore.setState({ byId: {} })
    useRevealStore.setState({ target: null })
    useUpdatesStore.setState({ status: null })
  })

  it('counts approvals and opens the oldest request after the dialog closes', () => {
    session('second', [request('newer')], { updatedAt: 20 })
    session('first', [request('older')], { updatedAt: 10 })
    session('idle', [request('outside-turn')], { turnStartedAt: null })
    useUpdatesStore.setState({
      status: {
        state: { kind: 'ready', version: '0.2.1' },
        mode: 'install',
        current: '0.2.0',
        updatedFrom: null,
        dismissed: null,
        readOnly: false,
        restartWhenIdle: { sessions: 2 },
      },
    })
    clickRequest(undefined, 'app.waitingApproval 2')
    expectTarget('first', 'older')
  })

  it('asks for an answer and opens the question', () => {
    const asking = session('asking', [request('choose', 'Which file?')])
    clickRequest([asking], 'app.waitingAnswer 1')
    expectTarget('asking', 'choose')
  })

  it('keeps the original wait for sessions that are still working', () => {
    const sessions = [session('working', [])]
    expect(RestartWaitNote({ children: 'waiting', sessions })).toBe('waiting')
    expect(openSession).not.toHaveBeenCalled()
  })

  it('subtracts each blocked session once even when it has several requests', () => {
    const working = session('working', [])
    const blocked = session('blocked', [request('read'), request('choose', 'Which file?')])
    clickRequest([working, blocked], 'app.waitingResponse 2', 1)
    expectTarget('blocked', 'read')
  })

  it('counts subagents with their owner but opens the child card', () => {
    session('outer', [])
    const parent = session('parent', [], { parentId: 'outer' })
    session('child', [request('grant')], { origin: 'subagent', parentId: parent.sessionId })
    clickRequest([parent, session('working', [])], 'app.waitingApproval 1', 1)
    expectTarget('child', 'grant')
  })

  it('skips a nonblocking decision even if it predates the approval', () => {
    const decision: DecisionEntry = {
      kind: 'decision',
      id: 'optional',
      format: 1,
      version: 1,
      title: 'Choose',
      context: '',
      options: [],
      compare: 'side',
      blocking: false,
      status: 'waiting',
      answer: null,
      fallbackMarkdown: '',
      after: null,
      at: 1,
    }
    const blocked = session('blocked', [decision, request('approve')])
    clickRequest([blocked], 'app.waitingApproval 1')
    expectTarget('blocked', 'approve')
  })

  it('uses the summary count and opens the session when the card read failed', () => {
    const failed = session('failed', [], {
      status: 'awaiting_permission',
      attention: 'permission',
      permissionCount: 2,
    })
    const inbox = useInboxRequestsStore.getState()
    inbox.setBucket('failed', { ...inbox.bySession.failed!, error: 'Offline' })
    clickRequest([failed], 'app.waitingResponse 2')
    expect(openSession).toHaveBeenCalledWith('failed', '/project/failed')
    expect(useRevealStore.getState().target).toBeNull()
  })
})
