import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { LimitReachedNotice } from '@renderer/features/session/limit-reached-notice'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const id = 'finished'

beforeEach(() => {
  applyLanguage('en')
  seedStores()
})
afterEach(cleanup)

function mount({ heldOutside = false, kept = false } = {}) {
  const { byId, upsert } = useSessionsStore.getState()
  const summary = byId[id]!
  upsert({
    ...summary,
    lastTurn: { reason: 'limit', endedAt: Date.now(), continuesAt: null },
  })
  useThreadsStore.setState({
    replicas: {
      [id]: {
        status: 'ready',
        ...(kept ? { kept: true } : {}),
        state: {
          order: [],
          byId: {},
          session: { ...summary, heldOutside, config: [], commands: [], queue: [] },
        },
      } as never,
    },
  })
  render(
    <TooltipProvider>
      <LimitReachedNotice sessionId={id} agentName="Claude Code" />
    </TooltipProvider>,
  )
  return screen.getByText('Switch agent').closest('button')!
}

it('opens the manual chooser on a stopped quota card without an inline retry', async () => {
  const button = mount()
  expect(button.hasAttribute('data-limit-switch-agent')).toBe(true)
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  await settle()
  expect(button.getAttribute('aria-expanded')).toBe('true')
})

it.each([
  ['held', 'Release this session from the terminal before switching agents'],
  ['loading', 'Loading agents on this computer…'],
  ['alone', 'No other available agents to switch to'],
])('explains why the switch is unavailable (%s)', (reason, message) => {
  if (reason === 'loading') useAgentsStore.setState({ loaded: false })
  if (reason === 'alone')
    useAgentsStore.setState({ order: [useSessionsStore.getState().byId[id]!.agentId] })
  mount({ heldOutside: reason === 'held' })
  const button = screen.getByRole('button', { name: 'Switch agent' })
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(button.getAttribute('aria-description')).toBe(message)
})

it('cannot open the chooser on a kept page', async () => {
  const button = mount({ kept: true })
  expect(button.hasAttribute('disabled')).toBe(true)
  fireEvent.click(button)
  await settle()
  expect(button.getAttribute('aria-expanded')).toBe('false')
})
