import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { LimitReachedNotice } from '@renderer/features/session/limit-reached-notice'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { setUsageHostFilter, useUsageStore } from '@renderer/stores/usage'
import { THIS_COMPUTER, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const id = 'finished'

beforeEach(() => {
  applyLanguage('en')
  seedStores()
})
afterEach(cleanup)

function mount({ heldOutside = false, kept = false, planned = false } = {}) {
  const { byId, upsert } = useSessionsStore.getState()
  const summary = byId[id]!
  upsert({
    ...summary,
    lastTurn: {
      reason: 'limit',
      endedAt: Date.now(),
      continuesAt: planned ? Date.now() + 3_600_000 : null,
    },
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
  expect(screen.getByRole('button', { name: 'View usage' }).hasAttribute('disabled')).toBe(false)
})

it.each(['stopped', 'waiting'] as const)('opens usage from a %s quota card', (state) => {
  const { main } = useViewStore.getState()
  const { hostFilter } = useUsageStore.getState()
  try {
    useViewStore.setState({ main: { kind: 'overview' } })
    setUsageHostFilter(state === 'stopped' ? 'studio' : null)
    mount({ planned: state === 'waiting' })
    const button = screen.getByRole('button', { name: 'View usage' })
    const card = button.closest('[data-limit-reached-notice]')
    expect(card?.getAttribute('data-limit-state')).toBe(state)
    expect(card?.querySelector('[data-limit-mute]')).toBeNull()
    fireEvent.click(button)
    expect(useViewStore.getState().main.kind).toBe('usage')
    expect(useUsageStore.getState().hostFilter).toBe(state === 'stopped' ? THIS_COMPUTER : null)
  } finally {
    useViewStore.setState({ main })
    setUsageHostFilter(hostFilter)
  }
})

it('cannot open the chooser on a kept page', async () => {
  const button = mount({ kept: true })
  expect(button.hasAttribute('disabled')).toBe(true)
  fireEvent.click(button)
  await settle()
  expect(button.getAttribute('aria-expanded')).toBe('false')
})
