import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { openInboxItem } from '@renderer/features/inbox/inbox-store'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/use-overview'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useRemindersStore } from '@renderer/stores/reminders'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview, openUsage, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

function summary(id: string, createdAt: number): AgentInboxItem {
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
    autoArchiveSummary: true,
    sessionArchived: true,
  }
}

async function renderOverview(width: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width)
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
  useSessionsStore.getState().setAll([])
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
  vi.useRealTimers()
  vi.restoreAllMocks()
  useOverviewUiStore.setState(useOverviewUiStore.getInitialState())
  useAgentInboxStore.setState(useAgentInboxStore.getInitialState())
})

it('opens a summary from another page directly in narrow Review, once per click', async () => {
  openUsage()
  expect(openInboxItem('c', null, 'session-c')).toBe(true)
  expect(useViewStore.getState().main.kind).toBe('overview')
  const container = await renderOverview(480)
  const title = () => container.querySelector('.k-ov-detail-title')?.textContent
  expect(title()).toBe('Summary c')

  const back = container.querySelector('.k-ov-narrow-bar button')
  if (back === null) throw new Error('Missing back button')
  fireEvent.click(back)
  expect(title()).toBeUndefined()
  act(() => {
    expect(openInboxItem('c', null, 'session-c')).toBe(true)
  })
  expect(title()).toBe('Summary c')
})

it('replaces a Review receipt and cancels its scheduled advance to the next row', async () => {
  openOverview()
  useOverviewUiStore.getState().setTab('review', true)
  useOverviewUiStore.getState().setPicked('review', 'msg:a')
  const container = await renderOverview(1200)
  const title = () => container.querySelector('.k-ov-detail-title')?.textContent
  expect(title()).toBe('Summary a')
  const archive = container.querySelector('[data-ov-primary]')
  if (archive === null) throw new Error('Missing archive button')
  vi.spyOn(useAgentInboxStore.getState(), 'archive').mockResolvedValue({
    ...summary('a', 3),
    status: 'done',
  })
  vi.useFakeTimers()
  await act(async () => {
    fireEvent.click(archive)
  })
  expect(container.querySelector('.k-ov-sent')).toBeTruthy()
  expect(container.textContent).not.toContain('Session restored')
  act(() => {
    expect(openInboxItem('c', null, 'session-c')).toBe(true)
  })
  expect(title()).toBe('Summary c')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
  expect(title()).toBe('Summary c')
})

it('prefers the live session to a stale archive snapshot in Review', async () => {
  seedStores()
  const item = { ...summary('a', 3), sessionId: 'finished' }
  useAgentInboxStore.setState({ byId: { a: item } })
  expect(openInboxItem(item.id, null, item.sessionId)).toBe(true)
  const container = await renderOverview(1200)
  const placeholder = () => container.querySelector('.k-ov-note-input')?.getAttribute('placeholder')
  expect(container.querySelector('.k-ov-detail-title')?.textContent).toBe(item.title)
  expect(placeholder()).toBe('Optional note or revision feedback…')
  const detail = () => container.querySelector('.k-ov-stage-inner')?.textContent
  expect(detail()).not.toContain('Session archived')
  await act(async () => useSessionsStore.getState().setAll([]))
  expect(placeholder()).toBe('Reply to restore and keep going…')
  expect(detail()).toContain('Session archived')
})
