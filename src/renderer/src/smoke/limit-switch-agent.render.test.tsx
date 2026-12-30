import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostSettingsPart, type HostSettingsPart } from '@shared/remote/host-admin'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { UsageAtLimitFooter } from '@renderer/features/session/composer/usage-at-limit'
import { LimitReachedNotice } from '@renderer/features/session/limit-reached-notice'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentsStore } from '@renderer/stores/agents'
import { retryHostScope } from '@renderer/stores/host-scope'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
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

describe('UsageAtLimitFooter remote host settings (#2506)', () => {
  let originalHosts: unknown

  beforeEach(() => {
    originalHosts = window.kettu.hosts
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS, loaded: true })
  })

  afterEach(() => {
    Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS, loaded: true })
  })

  function stubRemoteSettings(
    targetHostId: string,
    onSettingsGet: () => Promise<HostSettingsPart>,
  ) {
    const hostsProxy = new Proxy(window.kettu.hosts, {
      get(target, key) {
        if (key === 'request') {
          return (hostId: string, method: string) => {
            if (hostId === targetHostId && method === 'settings.get') return onSettingsGet()
            return new Promise(() => {})
          }
        }
        return Reflect.get(target, key)
      },
    })
    Object.defineProperty(window.kettu, 'hosts', { value: hostsProxy, configurable: true })
  }

  function addRemoteSession(sessionId: string, hostId: string) {
    const base = useSessionsStore.getState().byId[id]!
    useSessionsStore.getState().upsert({
      ...base,
      id: sessionId,
      agentId: 'claude-code',
      projectPath: onHost(hostId, '/Users/me/code/app'),
    })
    useThreadsStore.setState((s) => ({
      replicas: {
        ...s.replicas,
        [sessionId]: {
          status: 'ready',
          state: {
            order: [],
            byId: {},
            session: { ...base, id: sessionId, config: [], commands: [], queue: [] },
          },
        } as never,
      },
    }))
  }

  it('hides the row while another host settings request is pending, then shows that host value once loaded', async () => {
    const hostId = 'a1000000000000000000000000000001'
    const sessionId = 'remote-pending'
    const deferred = Promise.withResolvers<HostSettingsPart>()
    stubRemoteSettings(hostId, () => deferred.promise)
    addRemoteSession(sessionId, hostId)

    const { container } = render(
      <UsageAtLimitFooter sessionId={sessionId} agentId="claude-code" onLeave={() => {}} />,
    )
    await settle()
    expect(container.querySelector('[data-usage-at-limit]')).toBeNull()

    const remotePart: HostSettingsPart = {
      ...hostSettingsPart(DEFAULT_SETTINGS),
      atLimit: { 'claude-code': { mode: 'stop' } },
    }
    await act(async () => {
      deferred.resolve(remotePart)
      await settle()
    })

    const row = container.querySelector('[data-usage-at-limit]')
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain('Stops when quota runs out')
  })

  it('hides the row when reading another host settings fails, and shows it once a later read succeeds', async () => {
    const hostId = 'a1000000000000000000000000000002'
    const sessionId = 'remote-failed-then-ok'
    let fail = true
    stubRemoteSettings(hostId, () =>
      fail
        ? Promise.reject(new Error('Host offline'))
        : Promise.resolve({
            ...hostSettingsPart(DEFAULT_SETTINGS),
            atLimit: { 'claude-code': { mode: 'stop' } },
          }),
    )
    addRemoteSession(sessionId, hostId)

    const { container } = render(
      <UsageAtLimitFooter sessionId={sessionId} agentId="claude-code" onLeave={() => {}} />,
    )
    await settle()
    expect(container.querySelector('[data-usage-at-limit]')).toBeNull()

    fail = false
    await act(async () => {
      void retryHostScope(hostId)
      await settle()
    })

    const row = container.querySelector('[data-usage-at-limit]')
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain('Stops when quota runs out')
  })

  it('keeps the row hidden for an older remote host whose settings omit atLimit', async () => {
    const hostId = 'a1000000000000000000000000000003'
    const sessionId = 'remote-older-host'
    const deferred = Promise.withResolvers<HostSettingsPart>()
    stubRemoteSettings(hostId, () => deferred.promise)
    addRemoteSession(sessionId, hostId)

    const { container } = render(
      <UsageAtLimitFooter sessionId={sessionId} agentId="claude-code" onLeave={() => {}} />,
    )
    await settle()
    expect(container.querySelector('[data-usage-at-limit]')).toBeNull()

    const olderPart: HostSettingsPart = { ...hostSettingsPart(DEFAULT_SETTINGS) }
    delete olderPart.atLimit
    await act(async () => {
      deferred.resolve(olderPart)
      await settle()
    })

    expect(container.querySelector('[data-usage-at-limit]')).toBeNull()
  })

  it('keeps showing the local host row as before', async () => {
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS, loaded: false })
    const { container } = render(
      <UsageAtLimitFooter sessionId={id} agentId="claude-code" onLeave={() => {}} />,
    )
    await settle()
    const row = container.querySelector('[data-usage-at-limit]')
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain('Waits for reset, then continues')
  })
})
