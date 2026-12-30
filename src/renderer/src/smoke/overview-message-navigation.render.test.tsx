import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import * as notifications from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import {
  inboxUndoQueue,
  openInboxItem,
  useInboxUiStore,
} from '@renderer/features/inbox/inbox-store'
import {
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import * as narrow from '@renderer/features/shell/narrow'
import * as bridge from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { setHostWindowHidden } from '@renderer/lib/page-visibility'
import { useBotsStore } from '@renderer/stores/bots'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useRemindersStore } from '@renderer/stores/reminders'
import { useRoutinesStore } from '@renderer/stores/routines'
import * as sessions from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import {
  closeSettings,
  openOverview,
  openSettings,
  openUsage,
  useViewStore,
} from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

function summary(id: string, createdAt: number, archived = true): AgentInboxItem {
  return {
    id,
    sessionId: `session-${id}`,
    kind: 'report',
    renderKind: 'report',
    title: `Summary ${id}`,
    taskTitle: `Task ${id}`,
    createdAt,
    updatedAt: createdAt,
    unread: false,
    status: 'open',
    ...(archived ? { autoArchiveSummary: true as const, sessionArchived: true } : {}),
  }
}

async function renderOverview(width: number) {
  vi.spyOn(narrow, 'useNarrowWindow').mockReturnValue(width < 760)
  const { container } = render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
  return container
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  sessions.useSessionsStore.getState().setAll([])
  useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
  useRemindersStore.setState({ byId: {}, openBySession: {} })
  useAgentInboxStore.setState({
    byId: { a: summary('a', 3), b: summary('b', 2), c: summary('c', 1) },
    hosts: { a: null, b: null, c: null },
    loaded: true,
  })
})

afterEach(() => {
  cleanup()
  inboxUndoQueue.clearForTest()
  resetInboxRequestsStore()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useOverviewUiStore.setState(useOverviewUiStore.getInitialState())
  useInboxUiStore.setState(useInboxUiStore.getInitialState())
  useAgentInboxStore.setState(useAgentInboxStore.getInitialState())
})

it.each([540, 760, 1440])(
  'keeps one Overview title and the icon-only archive action named at %i px',
  async (width) => {
    openOverview()
    useOverviewUiStore.getState().setTab('overview')
    const page = await renderOverview(width)
    const top = page.querySelector('.k-ov-top')!
    expect(top.querySelector('.k-ov-seg')?.textContent).toContain('Overview')
    expect(top.textContent?.match(/Overview/g)).toHaveLength(1)
    const archive = top.querySelector('[aria-label="Archive notices"]')
    expect(archive?.getAttribute('title')).toBe('Archive notices')
    expect(archive?.textContent).toBe('')
  },
)

it.each([false, true])(
  'keeps failed notices available and retries just their host (partial=%s)',
  async (partial) => {
    const remote = summary('remote', 3, false)
    const local = summary('local', 4, false)
    useAgentInboxStore.setState({
      byId: partial ? { remote, local } : { remote },
      hosts: { remote: 'studio', local: null },
    })
    const reload = vi
      .spyOn(useAgentInboxStore.getState(), 'load')
      .mockResolvedValue({ ok: false, error: 'Offline' })
    const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
    const calls: (string | null)[] = []
    let failing = true
    const original = bridge.hostAt
    vi.spyOn(bridge, 'hostAt').mockImplementation((...args) => {
      const [host, method] = args
      if (method !== 'agentInbox.archiveReports') return original(...args)
      calls.push(host)
      if (host && failing) return Promise.reject(new Error('Remote timeout'))
      return Promise.resolve({ count: 1 } as never)
    })
    openOverview()
    useOverviewUiStore.getState().setTab('overview')
    await renderOverview(760)
    const archive = () => screen.queryByRole('button', { name: 'Archive notices' })
    fireEvent.click(archive()!)
    await settle()
    expect(calls).toEqual(partial ? ['studio', null] : ['studio'])
    expect(reload).toHaveBeenCalledWith('studio')
    expect(useAgentInboxStore.getState().byId.remote?.status).toBe('open')
    if (partial) expect(useAgentInboxStore.getState().byId.local?.status).toBe('done')
    expect(archive()?.hasAttribute('disabled')).toBe(false)
    const [title, action, options] = notify.mock.calls.at(-1)!
    expect(title).toContain('Studio')
    expect(options?.description).toContain('Remote timeout')
    expect(action?.label).toBe('Retry')
    failing = false
    calls.length = 0
    await act(async () => action!.onClick(document.createElement('button')))
    await settle()
    expect(calls).toEqual(['studio'])
    expect(archive()).toBeNull()
  },
)

it('reports partial refresh in the visible host scope and retries only failed computers', async () => {
  openOverview()
  useOverviewUiStore.getState().setTab('overview')
  const inbox = vi.spyOn(useAgentInboxStore.getState(), 'load').mockResolvedValue({ ok: true })
  vi.spyOn(useRoutinesStore.getState(), 'load').mockResolvedValue({ ok: true })
  vi.spyOn(useBotsStore.getState(), 'load').mockImplementation(async (id) =>
    id === 'studio' ? { ok: false, error: 'Offline' } : { ok: true },
  )
  const notify = vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  await renderOverview(760)
  fireEvent.click(screen.getByRole('button', { name: 'Refresh overview' }))
  await settle()
  const [title, action] = notify.mock.calls.at(-1)!
  expect(title).toContain('Studio')
  expect(title).toContain('Partially')
  inbox.mockClear()
  await act(async () => action!.onClick(document.createElement('button')))
  expect(inbox.mock.calls).toEqual([['studio']])
})

it('opens a summary from another page directly in narrow Inbox, once per click', async () => {
  openUsage()
  useOverviewUiStore.getState().setInboxProjectFilter('other-project')
  const newer = { ...summary('newer', 5), sessionId: 'session-c' }
  useAgentInboxStore.setState((s) => ({
    byId: { ...s.byId, newer },
    hosts: { ...s.hosts, newer: null },
  }))
  expect(openInboxItem('c', null, 'session-c')).toBe(true)
  expect(useOverviewUiStore.getState().inboxProjectFilter).toBeNull()
  expect(useViewStore.getState().main.kind).toBe('overview')
  const container = await renderOverview(480)
  const title = () => container.querySelector('.k-ib-read__title')?.textContent
  expect(title()).toBe('Summary c')

  const back = container.querySelector('.k-oi-from > button')
  if (back === null) throw new Error('Missing back button')
  fireEvent.click(back)
  expect(title()).toBeUndefined()
  act(() => {
    expect(openInboxItem('c', null, 'session-c')).toBe(true)
  })
  expect(title()).toBe('Summary c')
})

it('keeps the new selection when a queued answer commits', async () => {
  vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  const waiting: AgentInboxItem = {
    ...summary('a', 3),
    kind: 'hand_off',
    renderKind: 'question',
    autoArchiveSummary: undefined,
    sessionArchived: false,
  }
  useAgentInboxStore.setState((s) => ({ byId: { ...s.byId, a: waiting } }))
  expect(openInboxItem('a', null, 'session-a')).toBe(true)
  const container = await renderOverview(1200)
  const title = () => container.querySelector('.k-ib-read__title')?.textContent
  expect(title()).toBe('Summary a')
  const done = container.querySelector('[data-kettu-region="inbox-dock"] [data-kind="main"]')
  if (done === null) throw new Error('Missing done button')
  const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue({
    ...waiting,
    status: 'done',
  })
  fireEvent.click(done)
  expect(useInboxUiStore.getState().undoBanner).not.toBeNull()
  expect(container.textContent).not.toContain('Session restored')
  act(() => {
    expect(openInboxItem('c', null, 'session-c')).toBe(true)
  })
  expect(title()).toBe('Summary c')
  await act(async () => {
    await inboxUndoQueue.flushNow()
  })
  expect(answer).toHaveBeenCalledOnce()
  expect(title()).toBe('Summary c')
})

it('prefers the live session to a stale archive snapshot in Inbox', async () => {
  seedStores()
  const item = { ...summary('a', 3), sessionId: 'finished' }
  useAgentInboxStore.setState({ byId: { a: item } })
  expect(openInboxItem(item.id, null, item.sessionId)).toBe(true)
  const container = await renderOverview(1200)
  const placeholder = () =>
    container.querySelector('.k-ib-reply__input')?.getAttribute('placeholder')
  expect(container.querySelector('.k-ib-read__title')?.textContent).toBe(item.title)
  expect(placeholder()).toBe('Reply')
  const detail = () => container.querySelector('.k-ib-read')?.textContent
  expect(detail()).not.toContain('Session archived')
  await act(async () => sessions.useSessionsStore.getState().setAll([]))
  expect(placeholder()).toBe('Reply to restore and keep going…')
  expect(detail()).toContain('Session archived')
})

it('returns to the list after the last reminder and reads new messages only in detail', async () => {
  seedStores()
  await settle()
  const pinned = sessions.useSessionsStore.getState().byId.pinned
  if (pinned === undefined) throw new Error('Missing reminder session')
  sessions.useSessionsStore.getState().setAll([pinned])
  useAgentInboxStore.setState({ byId: {}, hosts: {} })
  const reminder = {
    id: 'review-deploy',
    sessionId: pinned.id,
    note: 'Check the rollout',
    at: 2000,
    setAt: 1000,
    updatedAt: 2000,
    status: 'due' as const,
    dueAt: 2000,
  }
  useRemindersStore.setState({
    byId: { [reminder.id]: reminder },
    openBySession: { [pinned.id]: reminder },
  })
  openOverview()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  useOverviewUiStore.getState().setTab('inbox')
  const container = await renderOverview(480)
  const select = () => {
    const row = container.querySelector('[data-inbox-item]')
    if (row === null) throw new Error('Missing Inbox row')
    fireEvent.click(row)
  }
  select()
  expect(container.querySelector('.k-ib-read')?.textContent).toContain(reminder.note)
  act(() => useRemindersStore.setState({ byId: {}, openBySession: {} }))
  expect(useInboxUiStore.getState().selectedInboxItemKey).toBeNull()
  expect(container.querySelector('.k-oi-from')).toBeNull()

  const mark = vi.spyOn(useAgentInboxStore.getState(), 'markRead').mockResolvedValue(undefined)
  vi.useFakeTimers()
  const item = { ...summary('later', 4), unread: true }
  act(() => useAgentInboxStore.setState({ byId: { later: item }, hosts: { later: null } }))
  const advance = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(650)
    })
  }
  await advance()
  expect(container.querySelector('.k-ib-read__title')).toBeNull()
  expect(mark).not.toHaveBeenCalled()
  select()
  const back = container.querySelector('.k-oi-from > button')
  if (back === null) throw new Error('Missing back button')
  fireEvent.click(back)
  expect(container.querySelector('.k-oi-from')).toBeNull()
  await advance()
  expect(mark).not.toHaveBeenCalled()
  select()
  await advance()
  expect(mark).toHaveBeenCalledExactlyOnceWith(item.id, false)
})

it('drops clicks and Enter when a new hand-off replaces the visible message', async () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  const initial: AgentInboxItem = {
    ...summary('a', 3),
    kind: 'hand_off',
    renderKind: 'question',
    autoArchiveSummary: undefined,
    sessionArchived: false,
  }
  useAgentInboxStore.setState({ byId: { a: initial }, hosts: { a: null } })
  expect(openInboxItem('a', null, initial.sessionId)).toBe(true)
  const container = await renderOverview(1200)
  const done = () => container.querySelector('[data-kettu-region="inbox-dock"] [data-kind="main"]')!
  act(() => {
    useAgentInboxStore.setState({ byId: { a: { ...initial, title: 'Replacement question' } } })
  })
  expect(container.querySelector('.k-ib-read__title')?.textContent).toBe('Replacement question')
  expect(fireEvent.keyDown(done(), { key: 'Enter' })).toBe(false)
  fireEvent.pointerDown(done())
  now.mockReturnValue(1700)
  fireEvent.click(done(), { detail: 1 })
  expect(useInboxUiStore.getState().undoBanner).toBeNull()
  fireEvent.click(done())
  expect(useInboxUiStore.getState().undoBanner).not.toBeNull()
})

it('keeps the other choice while a partial Inbox answer is retried and acknowledged', async () => {
  vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  const card: AgentInboxItem = {
    ...summary('a', 3),
    autoArchiveSummary: undefined,
    sessionArchived: false,
    kind: 'hand_off',
    renderKind: 'question',
    items: [
      { id: 'one', title: 'First', choices: [{ id: 'left', title: 'Left' }] },
      { id: 'two', title: 'Second', choices: [{ id: 'right', title: 'Right' }] },
    ],
  }
  useAgentInboxStore.setState({ byId: { a: card }, hosts: { a: null } })
  expect(openInboxItem('a', null, card.sessionId)).toBe(true)
  const container = await renderOverview(1200)
  const partial: AgentInboxItem = {
    ...card,
    items: [
      card.items![0]!,
      { ...card.items![1]!, answered: { choiceId: 'right', label: 'Right', at: 10 } },
    ],
    updatedAt: 10,
  }
  const answer = vi
    .spyOn(useAgentInboxStore.getState(), 'answer')
    .mockRejectedValueOnce(new Error('Offline'))
    .mockImplementationOnce(async () => {
      useAgentInboxStore.setState({ byId: { a: partial } })
      return partial
    })
    .mockResolvedValueOnce({ ...partial, status: 'done' })
  const pick = (name: string) => screen.getByRole('radio', { name })
  const send = () => screen.getByRole('button', { name: 'Send 1 now' })
  const flush = () => act(async () => inboxUndoQueue.flushNow())
  const note = () => container.querySelector<HTMLInputElement>('.k-ib-reply__input')!
  fireEvent.click(pick('Right'))
  fireEvent.change(note(), { target: { value: 'Second note' } })
  fireEvent.click(send())
  await flush()
  expect(pick('Right').getAttribute('aria-checked')).toBe('true')
  expect(note().value).toBe('Second note')
  fireEvent.click(send())
  fireEvent.click(pick('Left'))
  fireEvent.change(note(), { target: { value: 'First note' } })
  expect(screen.getByRole('button', { name: 'Send answers' }).hasAttribute('disabled')).toBe(true)
  await flush()
  expect(answer.mock.calls.slice(0, 2)).toEqual([
    ['a', { items: [{ itemId: 'two', choiceId: 'right' }], text: 'Second note' }],
    ['a', { items: [{ itemId: 'two', choiceId: 'right' }], text: 'Second note' }],
  ])
  expect(container.querySelectorAll('[data-locked]')).toHaveLength(1)
  expect(pick('Left').getAttribute('aria-checked')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Send answers' }))
  await flush()
  expect(answer).toHaveBeenLastCalledWith('a', {
    items: [{ itemId: 'one', choiceId: 'left' }],
    text: 'First note',
  })
})

it('keeps reply text with its run when a host reuses a message id', async () => {
  const initial: AgentInboxItem = {
    ...summary('a', 3),
    kind: 'failed',
    autoArchiveSummary: undefined,
    sessionArchived: false,
    turnId: 'first',
    context: 'First attempt',
  }
  useAgentInboxStore.setState({ byId: { a: initial }, hosts: { a: null } })
  expect(openInboxItem('a', null, initial.sessionId)).toBe(true)
  const container = await renderOverview(1200)
  const input = () => container.querySelector<HTMLInputElement>('.k-ib-reply__input')!
  const show = (item: AgentInboxItem) =>
    act(() => useAgentInboxStore.setState({ byId: { a: item } }))
  fireEvent.change(input(), { target: { value: 'Review the first failure' } })
  show({ ...initial, unread: true, updatedAt: 9 })
  expect(input().value).toBe('Review the first failure')
  show({ ...initial, turnId: 'second', times: 2 })
  expect(input().value).toBe('')
  fireEvent.change(input(), { target: { value: 'Try again' } })
  show({ ...initial, turnId: undefined, context: 'A different failure' })
  expect(input().value).toBe('')
  show(initial)
  expect(input().value).toBe('Review the first failure')
})

it('reads a message once after an uninterrupted view in front', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const item = { ...summary('a', 3), unread: true }
  useAgentInboxStore.setState({ byId: { a: item }, hosts: { a: null } })
  const mark = vi.spyOn(useAgentInboxStore.getState(), 'markRead').mockImplementation(async () => {
    // A failed host write restores the unread flag.
    useAgentInboxStore.setState({ byId: { a: { ...item, unread: false } } })
    await Promise.resolve()
    useAgentInboxStore.setState({ byId: { a: { ...item } } })
  })
  const readSession = vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  expect(openInboxItem('a', null, item.sessionId)).toBe(true)
  await renderOverview(1200)
  vi.useFakeTimers()
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  const setFocus = (value: boolean) => {
    focus.mockReturnValue(value)
    fireEvent(window, new Event(value ? 'focus' : 'blur'))
  }
  await advance(650)
  setFocus(true)
  await advance(350)
  setFocus(false)
  await advance(650)
  setFocus(true)
  visibility.mockReturnValue('hidden')
  fireEvent(document, new Event('visibilitychange'))
  await advance(650)
  expect(mark).not.toHaveBeenCalled()
  visibility.mockReturnValue('visible')
  fireEvent(document, new Event('visibilitychange'))
  await advance(350)
  act(() => openSettings())
  await advance(650)
  expect(mark).not.toHaveBeenCalled()
  expect(readSession).not.toHaveBeenCalled()

  act(() => closeSettings())
  await advance(599)
  // Focus may already be lost when the timer runs, before blur reaches the component.
  focus.mockReturnValue(false)
  await advance(1)
  expect(mark).not.toHaveBeenCalled()
  setFocus(false)
  setFocus(true)
  await advance(600)
  await advance(1800)
  expect(mark).toHaveBeenCalledExactlyOnceWith(item.id, false)
  expect(readSession).toHaveBeenCalledExactlyOnceWith(item.sessionId, false)
})

it('waits for the work detail to be in front before marking its report read', async () => {
  seedStores()
  await settle()
  const session = sessions.useSessionsStore.getState().byId.finished!
  sessions.useSessionsStore.getState().setAll([session])
  const item = { ...summary('a', 3), sessionId: session.id, unread: true, sessionArchived: false }
  useAgentInboxStore.setState({ byId: { a: item }, hosts: { a: null } })
  const mark = vi.spyOn(useAgentInboxStore.getState(), 'markRead').mockResolvedValue(undefined)
  const readSession = vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  openOverview()
  useOverviewUiStore.getState().setTab('overview')
  useOverviewUiStore.getState().selectItem('session:finished')
  setHostWindowHidden(true)
  try {
    const container = await renderOverview(1200)
    expect(container.querySelector('[data-kettu-region="overview-detail"]')).toBeTruthy()
    expect(mark).not.toHaveBeenCalled()
    expect(readSession).not.toHaveBeenCalled()
    act(() => setHostWindowHidden(false))
    expect(mark).toHaveBeenCalledExactlyOnceWith(item.id, false)
    expect(readSession).toHaveBeenCalledExactlyOnceWith(session.id, false)
  } finally {
    act(() => setHostWindowHidden(false))
  }
})

it('keeps a newly opened summary when the previous archive finishes late', async () => {
  expect(openInboxItem('a', null, 'session-a')).toBe(true)
  useAgentInboxStore.setState({ supportsV2ByHost: { local: false } })
  const container = await renderOverview(1200)
  const more = container.querySelector('.k-oi-from button[aria-label="More"]')
  if (!more) throw new Error('Missing message menu')
  const pending = Promise.withResolvers<AgentInboxItem>()
  const save = vi.spyOn(useAgentInboxStore.getState(), 'archive').mockReturnValue(pending.promise)
  fireEvent.click(more)
  await settle()
  fireEvent.click(screen.getByText('Remove from Inbox'))
  expect(save).toHaveBeenCalledOnce()
  act(() => {
    expect(openInboxItem('c', null, 'session-c')).toBe(true)
  })
  expect(container.querySelector('.k-ib-mine__status')).toBeNull()
  const second = Promise.withResolvers<AgentInboxItem>()
  const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockReturnValue(second.promise)
  vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  const input = container.querySelector('.k-ib-reply__input')
  const send = container.querySelector('.k-ib-reply__send')
  if (!input || !send) throw new Error('Missing reply controls')
  fireEvent.change(input, { target: { value: 'Continue' } })
  fireEvent.click(send)
  fireEvent.click(send)
  expect(answer).toHaveBeenCalledExactlyOnceWith('c', { text: 'Continue' }, undefined)

  await act(async () => {
    pending.resolve({ ...summary('a', 3), status: 'done' })
  })
  await act(async () => {
    second.resolve({ ...summary('c', 1), status: 'done' })
  })
  expect(container.querySelector('.k-ib-read__title')?.textContent).toBe('Summary c')
})

it('keeps a failed run draft out of the next alert for the same routine', async () => {
  const first: AgentInboxItem = {
    ...summary('first', 1),
    kind: 'failed',
    autoGenerated: true,
    autoArchiveSummary: undefined,
    sessionArchived: false,
    routineId: 'nightly',
    sender: { kind: 'routine', id: 'nightly' },
    turnId: 'run-1',
  }
  const next = {
    ...first,
    id: 'next',
    sessionId: 'session-next',
    turnId: 'run-2',
    times: 2,
    title: 'A different failure',
    createdAt: 2,
    updatedAt: 2,
  }
  const store = useAgentInboxStore.getState()
  useAgentInboxStore.setState({ byId: { first }, hosts: { first: null } })
  expect(openInboxItem(first.id, null, first.sessionId)).toBe(true)
  const container = await renderOverview(1200)
  const reply = () => {
    const input = container.querySelector<HTMLInputElement>('.k-ib-reply__input')
    if (!input) throw new Error('Missing reply input')
    return input
  }
  fireEvent.change(reply(), { target: { value: 'Retry the first build' } })
  expect(reply().value).toBe('Retry the first build')
  act(() => {
    store.receive({ removedId: first.id }, null)
    store.receive({ item: next }, null)
    expect(openInboxItem(first.id, null, first.sessionId)).toBe(false)
    expect(openInboxItem(next.id, null, next.sessionId)).toBe(true)
  })
  await settle()
  expect(container.querySelector('.k-ib-read__title')?.textContent).toBe(next.title)
  expect(reply().value).toBe('')
})

it('does not mark a message read behind Settings', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const mark = vi.spyOn(useAgentInboxStore.getState(), 'markRead').mockResolvedValue(undefined)
  const sessionRead = vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  const item = { ...summary('a', 3), unread: true }
  useAgentInboxStore.setState((s) => ({ byId: { ...s.byId, a: item } }))
  expect(openInboxItem(item.id, null, item.sessionId)).toBe(true)
  const settings = (open: boolean) =>
    act(() => useViewStore.setState((s) => ({ settings: { ...s.settings, open } })))
  await renderOverview(1200)
  vi.useFakeTimers()
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  focus.mockReturnValue(true)
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  await advance(200)
  settings(true)
  try {
    await advance(700)
    expect(mark).not.toHaveBeenCalled()
    expect(sessionRead).not.toHaveBeenCalled()
  } finally {
    settings(false)
  }
  await advance(650)
  expect(mark).toHaveBeenCalledExactlyOnceWith(item.id, false)
})

it('commits only the second answer and leaves the first question open in Overview', async () => {
  vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  const first = { id: 'one', title: 'First question', choices: [{ id: 'a', title: 'Pick A' }] }
  const second = { id: 'two', title: 'Second question', choices: [{ id: 'b', title: 'Pick B' }] }
  const item: AgentInboxItem = {
    ...summary('a', 3),
    kind: 'hand_off',
    renderKind: 'question',
    autoArchiveSummary: undefined,
    sessionArchived: false,
    items: [first, second],
  }
  useAgentInboxStore.setState((s) => ({ byId: { ...s.byId, a: item } }))
  expect(openInboxItem(item.id, null, item.sessionId)).toBe(true)
  const container = await renderOverview(1200)
  const receipt = {
    ...item,
    updatedAt: 4,
    items: [first, { ...second, answered: { choiceId: 'b', label: 'Pick B', at: 4 } }],
  }
  const request = vi
    .spyOn(bridge, 'hostAt')
    .mockRejectedValueOnce(new Error('Host offline'))
    .mockResolvedValueOnce({ item: receipt })
    .mockResolvedValueOnce({ item: { ...receipt, status: 'done' } })
  const submit = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }))
    await act(async () => {
      await inboxUndoQueue.flushNow()
    })
  }
  fireEvent.click(screen.getByRole('radio', { name: /Pick B/ }))
  await submit('Send 1 now')
  const partial = {
    id: item.id,
    answer: { items: [{ itemId: 'two', choiceId: 'b' }] },
  }
  expect(request).toHaveBeenCalledExactlyOnceWith(null, 'agentInbox.answer', partial)
  expect(useAgentInboxStore.getState().byId.a).toEqual(item)
  await submit('Send 1 now')
  expect(request).toHaveBeenNthCalledWith(2, null, 'agentInbox.answer', partial)
  expect(useAgentInboxStore.getState().byId.a).toEqual(receipt)
  expect(container.querySelector('.k-ib-read__title')?.textContent).toBe(item.title)
  expect(container.querySelectorAll('[data-locked]')).toHaveLength(1)
  fireEvent.click(screen.getByRole('radio', { name: /Pick A/ }))
  await submit('Send answers')
  expect(request).toHaveBeenCalledTimes(3)
  expect(request).toHaveBeenLastCalledWith(null, 'agentInbox.answer', {
    id: item.id,
    answer: { items: [{ itemId: 'one', choiceId: 'a' }] },
  })
  expect(useAgentInboxStore.getState().byId.a?.status).toBe('done')
})

it('sends to a second sender while the first archive is still in flight', async () => {
  vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  expect(openInboxItem('a', null, 'session-a')).toBe(true)
  useAgentInboxStore.setState({ supportsV2ByHost: { local: false } })
  const container = await renderOverview(1200)
  const pending = Promise.withResolvers<AgentInboxItem>()
  const archive = vi
    .spyOn(useAgentInboxStore.getState(), 'archive')
    .mockReturnValue(pending.promise)
  const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue({
    ...summary('c', 1),
    status: 'done',
  })
  const more = container.querySelector('.k-oi-from button[aria-label="More"]')
  if (!more) throw new Error('Missing message menu')
  fireEvent.click(more)
  await settle()
  fireEvent.click(screen.getByText('Remove from Inbox'))
  expect(archive).toHaveBeenCalledExactlyOnceWith('a')
  act(() => {
    expect(openInboxItem('c', null, 'session-c')).toBe(true)
  })
  const input = container.querySelector('.k-ib-reply__input')
  const send = container.querySelector('.k-ib-reply__send')
  if (!input || !send) throw new Error('Missing second reply controls')
  fireEvent.change(input, { target: { value: 'Continue C' } })
  fireEvent.click(send)
  await settle()
  expect(answer).toHaveBeenCalledExactlyOnceWith('c', { text: 'Continue C' }, undefined)
  await act(async () => {
    pending.resolve({ ...summary('a', 3), status: 'done' })
  })
  expect(container.querySelector('.k-ib-read__title')?.textContent).toBe('Summary c')
  expect(answer).toHaveBeenCalledOnce()
})

it('reads only in the foreground and does not retry a slow failed read until leaving', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const sessionRead = vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  const item = { ...summary('a', 3), unread: true }
  useAgentInboxStore.setState((s) => ({ byId: { ...s.byId, a: item } }))
  expect(openInboxItem(item.id, null, item.sessionId)).toBe(true)
  await renderOverview(1200)
  vi.useFakeTimers()
  const pending = Promise.withResolvers<{ item: AgentInboxItem }>()
  const request = vi.spyOn(bridge, 'hostAt').mockReturnValue(pending.promise)
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  await advance(700)
  expect(request).not.toHaveBeenCalled()
  focus.mockReturnValue(true)
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  await advance(300)
  visibility.mockReturnValue('hidden')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await advance(700)
  expect(request).not.toHaveBeenCalled()
  expect(sessionRead).not.toHaveBeenCalled()
  visibility.mockReturnValue('visible')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await advance(650)
  expect(request).toHaveBeenCalledExactlyOnceWith(null, 'agentInbox.markRead', {
    id: item.id,
    unread: false,
  })
  expect(useAgentInboxStore.getState().byId.a?.unread).toBe(false)
  await advance(1000)
  await act(async () => {
    pending.reject(new Error('Host offline'))
  })
  expect(useAgentInboxStore.getState().byId.a?.unread).toBe(true)
  await advance(2100)
  expect(request).toHaveBeenCalledOnce()
  expect(sessionRead).toHaveBeenCalledExactlyOnceWith(item.sessionId, false)
})

it('keeps two safe permission requests separate without a bulk approval button', async () => {
  seedStores()
  await settle()
  const waiting = sessions.useSessionsStore.getState().byId.waiting
  if (!waiting) throw new Error('Missing waiting session')
  const pair = [waiting, { ...waiting, id: 'other', title: 'Other session' }]
  sessions.useSessionsStore.getState().setAll(pair)
  await settle()
  useAgentInboxStore.setState({ byId: {}, hosts: {} })
  useRoutinesStore.setState({ byId: {}, order: [] })
  for (const { id, projectPath } of pair) {
    useInboxRequestsStore.getState().setBucket(id, {
      signature: id,
      loaded: true,
      error: null,
      askedAt: {},
      suggestions: [],
      entries: [
        {
          kind: 'tool',
          id,
          title: 'Read file',
          toolKind: 'read',
          status: 'pending',
          locations: [{ path: projectPath + '/index.ts' }],
          content: [],
          permission: {
            requestId: id,
            risk: 'safe',
            options: [
              { id: 'allow', name: 'Allow once', kind: 'allow_once' },
              { id: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
          permissionResult: null,
        },
      ],
    })
  }
  openOverview()
  useOverviewUiStore.getState().setTab('inbox')
  const container = await renderOverview(1200)
  expect(container.querySelectorAll('[data-inbox-item][data-wait]')).toHaveLength(2)
  expect(screen.queryByRole('button', { name: /allow all|approve all|select safe/i })).toBeNull()
})
