import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { hostOfSessionKey, rawSessionId, sessionKey } from '@shared/session-keys'
import {
  dismissAllAttentionNotices,
  noticeOf,
  useAttentionNotices,
} from '@renderer/app/attention-notices'
import { useAppCommands } from '@renderer/app/commands'
import * as hostSessions from '@renderer/app/host-sessions'
import * as toast from '@renderer/components/ui/toast'
import { useOverviewUiStore } from '@renderer/features/overview/use-overview'
import { onHost } from '@renderer/lib/host-paths'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import * as archivedSessions from '@renderer/stores/archived-sessions'
import { useSessionsStore } from '@renderer/stores/sessions'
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
  vi.restoreAllMocks()
  useAgentInboxStore.setState(useAgentInboxStore.getInitialState())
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

it('keeps a newer Review selection when an older archive lookup finishes', async () => {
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
  expect(useOverviewUiStore.getState().pickedOpen).toBe('msg:latest')
  pending.resolve({ status: 'found', summary: original })
  await settle()
  expect(useViewStore.getState().main.kind).toBe('overview')
})
