import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import {
  inboxUndoQueue,
  openInboxItem,
  useInboxUiStore,
} from '@renderer/features/inbox/inbox-store'
import { resetInboxRequestsStore } from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import * as narrow from '@renderer/features/shell/narrow'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useRemindersStore } from '@renderer/stores/reminders'
import * as sessions from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { seedStores, settle } from './fixtures'

const card: AgentInboxItem = {
  id: 'pair',
  sessionId: 'session-pair',
  kind: 'hand_off',
  renderKind: 'question',
  title: 'Two questions',
  taskTitle: 'Choose directions',
  createdAt: 3,
  updatedAt: 3,
  unread: false,
  status: 'open',
  items: [
    { id: 'one', title: 'First', choices: [{ id: 'left', title: 'Left' }] },
    { id: 'two', title: 'Second', choices: [{ id: 'right', title: 'Right' }] },
  ],
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  sessions.useSessionsStore.getState().setAll([])
  useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
  useRemindersStore.setState({ byId: {}, openBySession: {} })
  useAgentInboxStore.setState({ byId: { pair: card }, hosts: { pair: null }, loaded: true })
  vi.spyOn(narrow, 'useNarrowWindow').mockReturnValue(false)
  vi.spyOn(sessions, 'markSessionUnread').mockResolvedValue(undefined)
  expect(openInboxItem(card.id, null, card.sessionId)).toBe(true)
  render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
})

afterEach(() => {
  cleanup()
  inboxUndoQueue.clearForTest()
  resetInboxRequestsStore()
  vi.restoreAllMocks()
  useOverviewUiStore.setState(useOverviewUiStore.getInitialState())
  useInboxUiStore.setState(useInboxUiStore.getInitialState())
  useAgentInboxStore.setState(useAgentInboxStore.getInitialState())
})

it.each(['Enter', 'blur'])('omits a custom answer cleared with %s', async (end) => {
  const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockResolvedValue(card)
  const first = within(screen.getByRole('radiogroup', { name: 'First' }))
  const edit = (name: string, value: string) => {
    fireEvent.click(first.getByRole('radio', { name }))
    const input = first.getByRole('textbox')
    fireEvent.change(input, { target: { value } })
    return input
  }
  fireEvent.blur(edit('Write a note', 'Old answer'))
  const input = edit('Old answer', '')
  if (end === 'Enter') fireEvent.keyDown(input, { key: 'Enter' })
  else fireEvent.blur(input)
  fireEvent.click(screen.getByRole('radio', { name: 'Right' }))
  fireEvent.click(screen.getByRole('button', { name: /^Send (1 now|answers)$/ }))
  await act(async () => inboxUndoQueue.flushNow())
  expect(answer).toHaveBeenCalledExactlyOnceWith(card.id, {
    items: [{ itemId: 'two', choiceId: 'right' }],
  })
})

it('disables Later while a partial reply awaits its receipt', async () => {
  const pending = Promise.withResolvers<AgentInboxItem>()
  const answer = vi.spyOn(useAgentInboxStore.getState(), 'answer').mockReturnValue(pending.promise)
  const later = () => screen.getByRole('button', { name: 'Later' })
  fireEvent.click(screen.getByRole('radio', { name: 'Right' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send 1 now' }))
  const queued = later().hasAttribute('disabled')
  let flushed!: Promise<void>
  act(() => {
    flushed = inboxUndoQueue.flushNow()
  })
  expect(answer).toHaveBeenCalledTimes(1)
  const inFlight = later().hasAttribute('disabled')
  await act(async () => {
    pending.resolve(card)
    await flushed
  })
  expect({ queued, inFlight }).toEqual({ queued: true, inFlight: true })
  expect(later().hasAttribute('disabled')).toBe(false)
})
