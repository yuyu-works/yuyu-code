import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import type { AppCommand } from '@shared/ipc'
import { hostOfSessionKey, rawSessionId, sessionKey } from '@shared/session-keys'
import {
  dismissAllAttentionNotices,
  noticeOf,
  useAttentionNotices,
} from '@renderer/app/attention-notices'
import { useAppCommands } from '@renderer/app/commands'
import * as hostSessions from '@renderer/app/host-sessions'
import * as toast from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import * as narrow from '@renderer/features/shell/narrow'
import { onHost } from '@renderer/lib/host-paths'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import * as archivedSessions from '@renderer/stores/archived-sessions'
import { useSessionsStore } from '@renderer/stores/sessions'
import { sideWindowOf } from '@renderer/stores/sides'
import { openOverview, openUsage, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

function NoticeListeners() {
  useAppCommands()
  useAttentionNotices()
  return null
}

function watchNotices() {
  const shown = vi.spyOn(toast, 'eventToast').mockReturnValue('overview-notice')
  render(<NoticeListeners />)
  const openLatest = () => {
    const action = shown.mock.calls.at(-1)?.[1]
    if (action === undefined) throw new Error('Missing notification action')
    act(() => action.onClick(document.createElement('button')))
  }
  return { shown, openLatest }
}

function notify(item: AgentInboxItem) {
  const hostId = hostOfSessionKey(item.sessionId)
  noticeOf({
    kind: 'turn-ended',
    sessionId: rawSessionId(item.sessionId),
    ...(hostId ? { hostId } : {}),
    inboxItemId: item.id,
    title: item.title,
    body: 'Done',
  })
}

beforeEach(() => {
  seedStores()
  openUsage()
})

afterEach(() => {
  cleanup()
  dismissAllAttentionNotices()
  useOverviewUiStore.setState(useOverviewUiStore.getInitialState())
  useInboxUiStore.setState(useInboxUiStore.getInitialState())
  vi.restoreAllMocks()
  useAgentInboxStore.setState(useAgentInboxStore.getInitialState())
})

it('explains an unpaired target when opening a notice without a session summary', () => {
  const warning = vi.spyOn(toast, 'toast').mockImplementation(() => {})
  const { openLatest } = watchNotices()
  noticeOf({
    kind: 'permission',
    sessionId: 'missing',
    hostId: 'gone',
    title: 'Review',
    body: 'Check',
  })
  expect(warning).not.toHaveBeenCalled()
  openLatest()
  expect(warning.mock.calls.at(-1)?.[0]).toContain('not paired')
})

it('moves past an unpaired computer in a merged notification', () => {
  const warning = vi.spyOn(toast, 'toast').mockImplementation(() => {})
  const { shown, openLatest } = watchNotices()
  noticeOf({ kind: 'permission', sessionId: 'pinned', title: 'First', body: 'Check' })
  noticeOf({
    kind: 'permission',
    sessionId: 'missing',
    hostId: 'gone',
    title: 'Latest',
    body: 'Check',
  })
  expect(shown.mock.calls.at(-1)?.[1]?.keepOpen).toBe(true)
  openLatest()
  expect(warning.mock.calls.at(-1)?.[0]).toContain('not paired')
  expect(shown.mock.calls.at(-1)?.[0]).toMatchObject({ title: 'First' })
  openLatest()
  expect(useViewStore.getState().main).toEqual({ kind: 'session', sessionId: 'pinned' })
})

it('moves past a detached side chat in a merged notification', () => {
  const sessions = useSessionsStore.getState()
  const base = sessions.byId.pinned!
  sessions.upsert({ ...base, id: 'review', side: { of: 'pinned', access: 'read', readAt: 1 } })
  sessions.upsert({ ...base, id: 'moved' })
  const { shown, openLatest } = watchNotices()
  for (const sideSessionId of ['review', 'moved']) {
    noticeOf({
      kind: 'permission',
      sessionId: 'pinned',
      sideSessionId,
      title: sideSessionId,
      body: 'Check',
    })
  }
  openLatest()
  expect(shown.mock.calls.at(-1)?.[0]).toMatchObject({ title: 'review' })
  openLatest()
  expect(sideWindowOf('pinned')).toMatchObject({ open: true, shown: 'review' })
})

it.each([null, 'studio'])(
  'opens a handled summary on its original computer (%s) when only a namesake is cached',
  async (hostId) => {
    const archived = useSessionsStore.getState().byId.archived
    if (archived === undefined) throw new Error('Missing archived session')
    const id = 'archived-source'
    const sessionOn = (host: string | null) => ({
      ...archived,
      id: sessionKey(host, id),
      projectPath: onHost(host, archived.projectPath),
    })
    const original = sessionOn(hostId)
    const namesake = sessionOn(hostId === null ? 'studio' : null)
    useSessionsStore.setState({ byId: { [namesake.id]: namesake } })
    const item: AgentInboxItem = {
      id: 'handled-summary',
      sessionId: original.id,
      kind: 'report',
      renderKind: 'report',
      title: 'Earlier summary',
      taskTitle: 'Build',
      createdAt: 1,
      updatedAt: 2,
      status: 'done',
      unread: false,
      done: { answer: 'archive', at: 2 },
      autoArchiveSummary: true,
      sessionArchived: true,
    }
    useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: hostId } })
    vi.spyOn(hostSessions, 'hostListed').mockReturnValue(true)
    vi.spyOn(archivedSessions, 'hostSupportsArchivedLazy').mockReturnValue(true)
    const hydrate = vi
      .spyOn(archivedSessions, 'hydrateSessionSummaryResult')
      .mockResolvedValue({ status: 'found', summary: original })
    const { openLatest } = watchNotices()
    notify(item)
    openLatest()
    await settle()
    expect(hydrate).toHaveBeenCalledExactlyOnceWith(id, hostId, {
      includeFamily: true,
      force: true,
    })
    expect(useViewStore.getState().main).toMatchObject({ kind: 'session', sessionId: original.id })
  },
)

it('keeps a newer Inbox selection when an older archive lookup finishes', async () => {
  const original = useSessionsStore.getState().byId.archived
  if (!original) throw new Error('Missing archived session')
  const latest: AgentInboxItem = {
    id: 'latest',
    sessionId: 'new',
    kind: 'report',
    renderKind: 'report',
    title: 'Latest result',
    taskTitle: 'Build',
    createdAt: 3,
    updatedAt: 3,
    status: 'open',
    unread: false,
    autoArchiveSummary: true,
  }
  useSessionsStore.setState({ byId: {} })
  useAgentInboxStore.setState({ byId: { latest }, hosts: { latest: null }, loaded: true })
  openOverview()
  const pending = Promise.withResolvers<archivedSessions.SessionSummaryHydrationResult>()
  vi.spyOn(archivedSessions, 'hostSupportsArchivedLazy').mockReturnValue(true)
  const lookup = vi
    .spyOn(archivedSessions, 'hydrateSessionSummaryResult')
    .mockReturnValue(pending.promise)
  const { openLatest } = watchNotices()
  notify({ ...latest, id: 'earlier', sessionId: original.id })
  openLatest()
  expect(lookup).toHaveBeenCalledOnce()
  notify(latest)
  openLatest()
  expect(useOverviewUiStore.getState().tab).toBe('inbox')
  expect(useInboxUiStore.getState().pendingMessage?.itemId).toBe('latest')
  pending.resolve({ status: 'found', summary: original })
  await settle()
  expect(useViewStore.getState().main.kind).toBe('overview')
})

it('removes only the displayed summary from merged notices and stops suppressing it on Back', async () => {
  vi.spyOn(narrow, 'useNarrowWindow').mockReturnValue(true)
  useSessionsStore.getState().setAll([])
  const first: AgentInboxItem = {
    id: 'first',
    sessionId: 'legacy',
    kind: 'report',
    renderKind: 'report',
    title: 'First result',
    taskTitle: 'Preview',
    createdAt: 1,
    updatedAt: 1,
    status: 'open',
    unread: false,
    autoArchiveSummary: true,
  }
  const second = { ...first, id: 'second', sessionId: 'new', title: 'Second result' }
  useAgentInboxStore.setState({
    byId: { first, second },
    hosts: { first: null, second: null },
    loaded: true,
  })
  const { shown, openLatest } = watchNotices()
  notify(first)
  notify(second)
  expect(shown.mock.calls.at(-1)?.[1]?.keepOpen).toBe(true)
  openLatest()
  const { container } = render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
  expect(container.querySelector('.k-ib-read__title')?.textContent).toBe(second.title)
  expect(shown.mock.calls.at(-1)?.[0].title).toBe(first.title)
  shown.mockClear()
  notify(second)
  expect(shown).not.toHaveBeenCalled()
  notify({ ...second, sessionId: sessionKey('studio', second.sessionId) })
  expect(shown).toHaveBeenCalledTimes(1)
  const back = container.querySelector('.k-oi-from > button')
  if (back === null) throw new Error('Missing back button')
  fireEvent.click(back)
  notify(second)
  expect(shown).toHaveBeenCalledTimes(2)
})

it('keeps side chat completions separate from the main session report', () => {
  const item: AgentInboxItem = {
    id: 'main-report',
    sessionId: 'finished',
    kind: 'report',
    renderKind: 'report',
    title: 'Main result',
    taskTitle: 'Main',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: 'open',
    unread: true,
    autoGenerated: true,
  }
  useAgentInboxStore.setState({ byId: { [item.id]: item }, hosts: { [item.id]: null } })
  const { shown } = watchNotices()
  noticeOf({
    kind: 'turn-ended',
    sessionId: item.sessionId,
    sideSessionId: 'side',
    title: 'Side result',
    body: 'Done',
  })
  expect(shown.mock.calls.at(-1)?.[0].title).toBe('Side result')
  expect(useInboxUiStore.getState().inboxToast).toBeNull()
})

it('keeps an island request on its original computer while the remote session loads', async () => {
  const local = useSessionsStore.getState().byId.waiting
  if (!local) throw new Error('Missing waiting session')
  const remote = {
    ...local,
    id: sessionKey('studio', local.id),
    projectPath: onHost('studio', local.projectPath),
  }
  vi.spyOn(hostSessions, 'hostListed').mockReturnValue(true)
  vi.spyOn(archivedSessions, 'hostSupportsArchivedLazy').mockReturnValue(true)
  const hydrate = vi
    .spyOn(archivedSessions, 'hydrateSessionSummaryResult')
    .mockResolvedValue({ status: 'found', summary: remote })
  const original = window.kettu
  let send: ((command: AppCommand) => void) | undefined
  const app = new Proxy(original.app, {
    get(target, key) {
      if (key !== 'onCommand') return Reflect.get(target, key)
      return (listener: typeof send) => {
        send = listener
        return () => {}
      }
    },
  })
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(original, {
      get: (target, key) => (key === 'app' ? app : Reflect.get(target, key)),
    }),
  })
  try {
    watchNotices()
    act(() =>
      send!({
        kind: 'open-overview-request',
        hostId: 'studio',
        sessionId: local.id,
        entryId: 'ask',
      }),
    )
    await settle()
    expect(useInboxUiStore.getState().requestCardOpen).toBe(false)
    expect(hydrate).toHaveBeenCalledExactlyOnceWith(local.id, 'studio', {
      includeFamily: true,
      force: true,
    })
    expect(useViewStore.getState().main).toMatchObject({ kind: 'session', sessionId: remote.id })
  } finally {
    Object.defineProperty(window, 'kettu', { value: original, configurable: true })
  }
})
