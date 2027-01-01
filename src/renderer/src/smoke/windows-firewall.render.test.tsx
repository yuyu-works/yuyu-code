import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FirewallChange, FirewallStatus } from '@shared/ipc'
import type { RemoteStatus } from '@shared/remote/status'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { RelayCard } from '@renderer/features/settings/remote-relay-choice'
import { RemoteSwitchRow } from '@renderer/features/settings/remote-section'
import { applyLanguage } from '@renderer/lib/i18n'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { useRemoteStore } from '@renderer/stores/remote'
import { useSettingsStore } from '@renderer/stores/settings'
import { seedStores, settle } from './fixtures'

const flags = vi.hoisted(() => ({ windows: true, web: false }))
vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  get isWindows() {
    return flags.windows
  },
  get isMac() {
    return !flags.windows
  },
  get isWeb() {
    return flags.web
  },
}))

const firewall = {
  check: vi.fn<() => Promise<FirewallStatus>>(),
  allow: vi.fn<() => Promise<FirewallChange>>(),
  open: vi.fn(async () => {}),
}
const home = { id: 'home', name: 'Home', url: 'https://home.example', enabled: true, pin: null }
const own = { ...home, pinned: false, web: false, version: null, rtt: 12, keyEnd: null }
const status: RemoteStatus = {
  state: 'on',
  hostName: 'Desk',
  systemName: 'Desk',
  online: [],
  plainTextKey: false,
  devices: [
    {
      id: 'one',
      name: 'Phone',
      kind: 'ios',
      platform: 'iOS',
      model: '',
      addedAt: 1,
      lastConnectedAt: null,
      account: null,
      publicKey: '',
    },
  ],
  direct: { state: 'listening', port: 443, addresses: [] },
  relay: { state: 'off', ownRelays: [own] },
}
const original = useSettingsStore.getState()
const remote = useRemoteStore.getState()
const title = 'Windows Firewall is blocking devices from connecting directly'

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  flags.windows = true
  flags.web = false
  firewall.check.mockReset().mockResolvedValue({ state: 'blocked' })
  firewall.allow.mockReset()
  firewall.open.mockClear()
  const settings = original.settings
  useSettingsStore.setState({
    settings: {
      ...settings,
      remote: {
        ...settings.remote,
        enabled: true,
        ownRelays: [home],
        officialRelay: false,
        communityRelay: false,
      },
    },
  })
  useRemoteStore.setState({ status })
})
afterEach(() => {
  cleanup()
  useSettingsStore.setState(original)
  useRemoteStore.setState(remote)
})

async function mount(hostId: string | null = null, relay = false) {
  const scope = {
    ...LOCAL_SCOPE,
    hostId,
    api: { ...LOCAL_SCOPE.api, remote: { ...LOCAL_SCOPE.api.remote, firewall } },
  }
  render(
    <HostScopeContext.Provider value={scope}>
      <TooltipProvider>
        <RemoteSwitchRow />
        {relay && <RelayCard />}
      </TooltipProvider>
    </HostScopeContext.Provider>,
  )
  await settle()
}
it('shows the connected relay, then the last relay warning and the offline hint', async () => {
  await mount(null, true)
  expect(screen.getByText(title)).toBeTruthy()
  expect(screen.getByText('Devices still connect through the relay, just slower.')).toBeTruthy()
  fireEvent.click(screen.getByRole('switch', { name: 'Home' }))
  await settle()
  expect(
    screen.getByText(
      'Windows Firewall is blocking them now, so they won’t be able to connect after this.',
    ),
  ).toBeTruthy()
  fireEvent.click(screen.getByText('Cancel'))
  const calls = firewall.check.mock.calls.length
  act(() => useRemoteStore.setState({ status: { ...status, relay: { state: 'off' } } }))
  await settle()
  expect(firewall.check.mock.calls.length).toBeGreaterThan(calls)
  expect(
    screen.getByText('No relay is in use, so devices can’t reach this computer now.'),
  ).toBeTruthy()
})

it.each(['clear', 'cancelled', 'failed', 'unknown'] as const)(
  'handles %s after administrator confirmation',
  async (result) => {
    let finish!: (result: FirewallChange) => void
    firewall.allow.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await mount()
    fireEvent.click(screen.getByText('Allow'))
    expect(screen.getByText('Confirm in the Windows prompt…')).toBeTruthy()
    fireEvent.focus(window)
    await act(async () => finish(result))
    if (result === 'clear' || result === 'unknown') {
      expect(screen.queryByText(title)).toBeNull()
      expect(document.querySelector('.k-status-tag[data-tone="ok"]')).toBeTruthy()
    } else if (result === 'cancelled') {
      expect(screen.getByText('Allow')).toBeTruthy()
      expect(screen.queryByText(/Couldn’t change it/)).toBeNull()
    } else {
      expect(screen.getByText(/Couldn’t change it/)).toBeTruthy()
      fireEvent.click(screen.getByText('Open firewall settings'))
      expect(firewall.open).toHaveBeenCalledTimes(1)
    }
  },
)

it('offers system settings for block-all and rechecks on focus', async () => {
  firewall.check.mockResolvedValueOnce({ state: 'settings' }).mockResolvedValue({ state: 'clear' })
  await mount()
  expect(screen.getByText('Open firewall settings')).toBeTruthy()
  expect(screen.queryByText('Allow')).toBeNull()
  fireEvent.focus(window)
  await settle()
  expect(screen.queryByText(title)).toBeNull()
})

it('keeps relay and listener failures ahead of the firewall', async () => {
  await mount()
  expect(screen.getByText(title)).toBeTruthy()
  act(() =>
    useRemoteStore.setState({
      status: {
        ...status,
        relay: { state: 'off', ownRelays: [{ ...own, connection: { state: 'conflict' } }] },
      },
    }),
  )
  expect(screen.queryByText(title)).toBeNull()
  act(() =>
    useRemoteStore.setState({
      status: { ...status, direct: { state: 'failed', port: 443, reason: 'address_missing' } },
    }),
  )
  expect(screen.queryByText(title)).toBeNull()
  expect(document.querySelector('.k-status[data-failed]')).toBeTruthy()
})

it.each(['mac', 'web', 'remote', 'off'])('skips checks for %s', async (mode) => {
  flags.windows = mode !== 'mac'
  flags.web = mode === 'web'
  if (mode === 'off') useRemoteStore.setState({ status: { ...status, direct: { state: 'off' } } })
  await mount(mode === 'remote' ? 'other' : null)
  expect(firewall.check).not.toHaveBeenCalled()
  expect(screen.queryByText(title)).toBeNull()
})

it('waits for the first system prompt, and ignores an older check on focus', async () => {
  await applyLanguage('zh-CN')
  let finish!: (status: FirewallStatus) => void
  firewall.check.mockResolvedValueOnce({ state: 'pending', retryAfterMs: 1 }).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await mount()
  const blocked = 'Windows 防火墙挡着，设备没法直接连进来'
  expect(screen.queryByText(blocked)).toBeNull()
  expect(firewall.check).toHaveBeenCalledTimes(2)
  fireEvent.focus(window)
  await settle()
  expect(screen.getByText(blocked)).toBeTruthy()
  await act(async () => finish({ state: 'clear' }))
  expect(screen.getByText('允许')).toBeTruthy()
})

it('leaves an unknown policy out of the last relay confirmation', async () => {
  firewall.check.mockResolvedValue({ state: 'unknown' })
  await mount(null, true)
  fireEvent.click(screen.getByRole('switch', { name: 'Home' }))
  await settle()
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  expect(screen.queryByText(/Windows Firewall/)).toBeNull()
})

it('keeps the sign-in button ahead of Allow when signed out', async () => {
  const settings = useSettingsStore.getState().settings
  useSettingsStore.setState({
    settings: { ...settings, cloud: { ...settings.cloud, enabled: true } },
  })
  useRemoteStore.setState({ status: { ...status, relay: { state: 'signed_out' } } })
  await mount()
  const buttons = screen.getAllByRole('button').map((button) => button.textContent?.trim())
  expect(buttons).toContain('Sign in')
  expect(buttons).toContain('Allow')
  expect(buttons.indexOf('Sign in')).toBeLessThan(buttons.indexOf('Allow'))
})

it('omits the second hint line while the relay is connecting, but keeps failed', async () => {
  useRemoteStore.setState({
    status: {
      ...status,
      relay: {
        state: 'off',
        ownRelays: [{ ...own, rtt: null, connection: { state: 'connecting' } }],
      },
    },
  })
  firewall.allow.mockResolvedValue('failed')
  await mount()
  expect(screen.getByText(title)).toBeTruthy()
  expect(document.querySelectorAll('.ui-sg-label small')).toHaveLength(1)
  expect(
    screen.queryByText('No relay is in use, so devices can’t reach this computer now.'),
  ).toBeNull()
  fireEvent.click(screen.getByText('Allow'))
  await settle()
  expect(screen.getByText(/Couldn’t change it/)).toBeTruthy()
})
