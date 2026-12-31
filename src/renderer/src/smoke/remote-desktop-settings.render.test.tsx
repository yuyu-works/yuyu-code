import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LoginItemStatus, SettingsUpdate } from '@shared/ipc'
import type { RemoteDesktopHostStatus } from '@shared/remote-desktop'
import { DEFAULT_SETTINGS } from '@shared/settings'
import {
  clearRemoteDesktopHostStatusCache,
  useRemoteDesktopHostStatus,
} from '@renderer/features/remote-desktop/remote-desktop-client'
import { useRemoteDesktopRows } from '@renderer/features/remote-desktop/settings-rows'
import { ThisComputerStatusButton } from '@renderer/features/remote-desktop/this-computer-popover'
import { useRemoteSection } from '@renderer/features/settings/remote-section-def'
import { Row, SectionBody } from '@renderer/features/settings/rows'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettings, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const flags = vi.hoisted(() => ({ privacy: false, platform: 'darwin' }))
vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  get PRIVACY_SCREEN() {
    return flags.privacy
  },
}))
vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  get platform() {
    return flags.platform
  },
  get isMac() {
    return flags.platform === 'darwin'
  },
  get isWindows() {
    return flags.platform === 'win32'
  },
}))

const { kettu } = window
let status: RemoteDesktopHostStatus
const request = vi.fn(async (method: string, params: unknown) => {
  if (method === 'remoteDesktop.disconnectAll') {
    status = { ...status, viewerCount: 0, activeController: null }
  }
  if (method === 'remoteDesktop.requestPermission') {
    const key = (params as { permission: 'screenRecording' | 'accessibility' }).permission
    const permissions = { ...status.permissions, [key]: true }
    status = {
      ...status,
      permissions,
      permissionsReady: permissions.screenRecording && permissions.accessibility,
    }
  }
  return status
})
const login = vi.fn<() => Promise<LoginItemStatus>>()
const openLoginSettings = vi.fn(async () => {})
const update = vi.fn(async (patch: SettingsUpdate) => {
  const { settings } = useSettingsStore.getState()
  return {
    ...settings,
    general: { ...settings.general, ...patch.general },
    remote: { ...settings.remote, ...patch.remote },
  }
})
beforeEach(() => {
  flags.privacy = false
  flags.platform = 'darwin'
  seedStores()
  login.mockResolvedValue({ available: true, enabled: true, requiresApproval: false })
  const settings = structuredClone(DEFAULT_SETTINGS)
  settings.remote.enabled = true
  settings.remoteDesktop.enabled = true
  settings.remoteDesktop.defaultQuality = 'auto'
  useSettingsStore.setState({ loaded: true, settings })
  status = {
    supported: true,
    installed: true,
    enabled: true,
    permissionsReady: true,
    permissions: { screenRecording: true, accessibility: true },
    hardwareEncoder: false,
    displays: [],
    viewerCount: 0,
    activeController: null,
    agentOperator: null,
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: Object.create(kettu, {
      settings: { value: { update } },
      loginItem: { value: { getStatus: login, openSettings: openLoginSettings } },
      remoteDesktop: { value: { request, onEvent: () => () => {} } },
    }),
  })
})
afterEach(() => {
  cleanup()
  clearRemoteDesktopHostStatusCache()
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
  vi.clearAllMocks()
})

function Rows() {
  return useRemoteDesktopRows(true).rows.map((row) => <Row key={row.id} row={row} />)
}

function Readiness() {
  const section = useRemoteSection()
  const rows = section.rows.filter((row) => row.group?.id === 'readiness')
  return <SectionBody section={{ ...section, rows }} />
}

const connected = 'You can connect while this computer is on and someone has signed in.'

async function showReadiness() {
  openSettings('remote')
  render(<Readiness />)
  await settle()
  return within(screen.getByRole('region', { name: 'When you’re away' }))
}

it('waits for login approval and refreshes once on return without another screen probe', async () => {
  const settings = structuredClone(useSettingsStore.getState().settings)
  settings.remote.preventSleep = 'ac'
  useSettingsStore.setState({ settings })
  login.mockResolvedValueOnce({ available: true, enabled: true, requiresApproval: true })
  const group = await showReadiness()
  expect(group.queryByText(connected)).toBeNull()
  fireEvent.click(group.getByRole('button', { name: 'Approve in System Settings' }))
  await settle()
  expect(openLoginSettings).toHaveBeenCalledExactlyOnceWith()
  expect(update).not.toHaveBeenCalled()
  expect(login).toHaveBeenCalledTimes(1)
  fireEvent.focus(window)
  await settle()
  expect(login).toHaveBeenCalledTimes(2)
  expect(group.getByText(connected)).toBeTruthy()
  login.mockRejectedValueOnce(new Error('Unavailable'))
  fireEvent.focus(window)
  await settle()
  expect(group.queryByText(connected)).toBeNull()
  expect(group.getByText('Couldn’t check')).toBeTruthy()
  expect(request).toHaveBeenCalledExactlyOnceWith('remoteDesktop.probePermissions', {})
})

it('offers the checks only with remote access on at this computer', async () => {
  const settings = structuredClone(useSettingsStore.getState().settings)
  settings.remote.enabled = false
  useSettingsStore.setState({ settings })
  openSettings('remote')
  const view = render(<Readiness />)
  await settle()
  expect(screen.queryByText('When you’re away')).toBeNull()
  view.rerender(
    <HostScopeContext.Provider value={{ ...LOCAL_SCOPE, hostId: 'elsewhere' }}>
      <Readiness />
    </HostScopeContext.Provider>,
  )
  act(() =>
    useSettingsStore.setState({
      settings: { ...settings, remote: { ...settings.remote, enabled: true } },
    }),
  )
  fireEvent.focus(window)
  await settle()
  expect(screen.queryByText('When you’re away')).toBeNull()
  expect(login).not.toHaveBeenCalled()
})

it('changes just the requested setting, rechecks login and links to the desktop switch', async () => {
  const settings = structuredClone(useSettingsStore.getState().settings)
  settings.general.openAtLogin = true
  settings.remoteDesktop.enabled = false
  useSettingsStore.setState({ settings })
  login.mockResolvedValueOnce({ available: true, enabled: false, requiresApproval: false })
  const group = await showReadiness()
  fireEvent.click(group.getByRole('button', { name: 'Turn on' }))
  await settle()
  expect(group.queryByRole('button', { name: 'Turn on' })).toBeNull()
  fireEvent.click(group.getByRole('button', { name: 'Keep awake when plugged in' }))
  await settle()
  expect(group.queryByRole('button', { name: 'Keep awake when plugged in' })).toBeNull()
  expect(group.queryByText(connected)).toBeNull()
  fireEvent.click(group.getByRole('button', { name: 'Go to setting' }))
  expect(useViewStore.getState().settings.row).toBe('remote-desktop')
  expect(update.mock.calls).toEqual([
    [{ general: { openAtLogin: true } }],
    [{ remote: { preventSleep: 'ac' } }],
  ])
})

it.each(['screenRecording', 'accessibility'] as const)(
  'links to the missing %s permission without requesting it',
  async (permission) => {
    const settings = structuredClone(useSettingsStore.getState().settings)
    settings.remote.preventSleep = 'always'
    useSettingsStore.setState({ settings })
    status.permissions[permission] = false
    status.permissionsReady = false
    const group = await showReadiness()
    expect(group.queryByText(connected)).toBeNull()
    fireEvent.click(group.getByRole('button', { name: 'Go to setting' }))
    expect(useViewStore.getState().settings.row).toBe(
      permission === 'screenRecording'
        ? 'remote-desktop-screen-recording'
        : 'remote-desktop-accessibility',
    )
    expect(request).not.toHaveBeenCalledWith('remoteDesktop.requestPermission', expect.anything())
    expect(update).not.toHaveBeenCalled()
  },
)

it('does not assume missing login or screen status is a pass', async () => {
  login.mockResolvedValueOnce({ available: true, enabled: null, requiresApproval: false })
  request.mockRejectedValueOnce(new Error('Unavailable'))
  const group = await showReadiness()
  expect(group.getAllByText('Couldn’t check')).toHaveLength(2)
  expect(group.queryByText(connected)).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
})

it.each([
  ['darwin', ['System Settings › Energy', 'FileVault', 'Closing the lid']],
  ['win32', ['BIOS', 'After a restart', 'Power Options']],
  ['linux', ['After a restart']],
] as const)('starts collapsed and only lists %s checks', async (platform, hints) => {
  flags.platform = platform
  const group = await showReadiness()
  const toggle = group.getByRole('button', { name: 'Things to check yourself' })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(group.queryByRole('list')).toBeNull()
  fireEvent.click(toggle)
  const items = group.getAllByRole('listitem')
  expect(items).toHaveLength(hints.length)
  hints.forEach((hint, index) => expect(items[index].textContent).toContain(hint))
  if (platform === 'linux') {
    expect(group.queryByRole('button', { name: 'Go to setting' })).toBeNull()
    expect(request).not.toHaveBeenCalled()
  }
})

async function popover(label: string) {
  render(<ThisComputerStatusButton status={status} />)
  const button = screen.getByRole('button', { name: label })
  expect(button.querySelector('i')).toBeNull()
  fireEvent.click(button)
  await settle()
  expect(screen.getByRole('dialog', { name: 'This Mac' })).toBeTruthy()
}

it.each(['popover', 'settings'])(
  'writes the same four controls in %s and hides disabled privacy',
  async (place) => {
    if (place === 'popover') await popover('This Mac can be connected to')
    else {
      openSettings('remote')
      render(<Rows />)
      await settle()
    }
    expect(screen.queryByRole('switch', { name: 'Privacy screen' })).toBeNull()
    expect(request).not.toHaveBeenCalledWith('remoteDesktop.privacyInfo', {})
    for (const [name, key] of [
      ['Lock the screen when a session ends', 'autoLockOnDisconnect'],
      ['Share the clipboard', 'shareClipboard'],
      ['Match shortcut keys between systems', 'smartModifierMap'],
    ] as const) {
      const control = screen.getByRole('switch', { name })
      fireEvent.click(control)
      await settle()
      expect(update).toHaveBeenCalledWith({
        remoteDesktop: { [key]: !DEFAULT_SETTINGS.remoteDesktop[key] },
      })
    }
    fireEvent.click(screen.getByRole('radio', { name: 'Crisp' }))
    await settle()
    expect(update).toHaveBeenCalledWith({ remoteDesktop: { defaultQuality: 'crisp' } })
  },
)

for (const place of ['popover', 'settings']) {
  it.each(['darwin', 'win32', 'linux'])(
    'offers enabled privacy only on Mac in the ' + place + ' on %s',
    async (platform) => {
      flags.privacy = true
      flags.platform = platform
      if (place === 'settings') {
        openSettings('remote')
        render(<Rows />)
      } else {
        const view = render(<ThisComputerStatusButton status={status} />)
        if (platform === 'linux') {
          expect(view.container.childElementCount).toBe(0)
        } else {
          const name =
            platform === 'darwin' ? 'This Mac can be connected to' : 'This PC can be connected to'
          fireEvent.click(screen.getByRole('button', { name }))
        }
      }
      await settle()
      const control = screen.queryByRole('switch', { name: 'Privacy screen' })
      if (platform === 'darwin') {
        expect(control).toBeTruthy()
        expect(request).toHaveBeenCalledWith('remoteDesktop.privacyInfo', {})
      } else {
        expect(control).toBeNull()
        expect(request).not.toHaveBeenCalledWith('remoteDesktop.privacyInfo', {})
      }
    },
  )
}

function LocalStatus() {
  const { status, unknown } = useRemoteDesktopHostStatus(null, true)
  return <ThisComputerStatusButton status={status} unknown={unknown} />
}

it('offers a retry and permission actions after a failed local read', async () => {
  request.mockRejectedValueOnce(new Error('Timeout')).mockRejectedValueOnce(new Error('Timeout'))
  render(<LocalStatus />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Couldn’t read Remote Desktop status' }))
  await settle()
  expect(screen.queryByText('Checking availability…')).toBeNull()
  for (const label of ['Screen Recording', 'Accessibility']) {
    expect(
      screen.getByRole('button', { name: `Grant ${label} permission` }).hasAttribute('disabled'),
    ).toBe(false)
  }
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await settle()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(screen.getByRole('button', { name: 'This Mac can be connected to' })).toBeTruthy()
})

it('identifies the controller and remaining viewers and disconnects all locally', async () => {
  render(<LocalStatus />)
  await settle()
  // A permission probe sees a new controller before the hub gets a status event.
  status = {
    ...status,
    viewerCount: 3,
    activeController: {
      deviceName: 'Phone',
      deviceId: 'phone',
      viewerId: 'viewer',
      via: 'p2p',
    },
  }
  fireEvent.click(screen.getByRole('button', { name: 'This Mac can be connected to' }))
  await settle()
  expect(screen.getByRole('button', { name: 'Phone is controlling this Mac' })).toBeTruthy()
  expect(screen.getByText('Phone is controlling')).toBeTruthy()
  expect(screen.getByText('2 other devices watching')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect all' }))
  await settle()
  expect(request).toHaveBeenCalledWith('remoteDesktop.disconnectAll', {})
  expect(request).toHaveBeenLastCalledWith('remoteDesktop.status', {})
  expect(screen.queryByText('Phone is controlling')).toBeNull()
  expect(screen.queryByText('2 other devices watching')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Disconnect all' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'This Mac can be connected to' }))
  await settle()
  expect(screen.getByRole('button', { name: 'This Mac can be connected to' })).toBeTruthy()
})

it('counts read-only viewers once and links to local settings', async () => {
  status.viewerCount = 2
  await popover('2 devices connected to this Mac')
  expect(screen.getByText('Read-only: watch without sending input')).toBeTruthy()
  expect(screen.queryByText(/other device watching/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Settings ›' }))
  expect(useViewStore.getState().settings).toMatchObject({
    section: 'remote',
    row: 'remote-desktop',
    open: true,
  })
})

it('names both missing permissions and grants them independently', async () => {
  status.permissions = { screenRecording: false, accessibility: false }
  status.permissionsReady = false
  await popover('Permissions needed on this Mac')
  expect(
    screen.getByText('Screen Recording and Accessibility permissions are still needed'),
  ).toBeTruthy()
  for (const [key, label] of [
    ['screenRecording', 'Screen Recording'],
    ['accessibility', 'Accessibility'],
  ]) {
    fireEvent.click(screen.getByRole('button', { name: `Grant ${label} permission` }))
    await settle()
    expect(request).toHaveBeenCalledWith('remoteDesktop.requestPermission', { permission: key })
    expect(screen.queryByRole('button', { name: `Grant ${label} permission` })).toBeNull()
  }
  expect(screen.getAllByText('Granted')).toHaveLength(2)
})

it('does not advertise access before settings load or when remote access is off', async () => {
  useSettingsStore.setState({ loaded: false })
  await popover('Checking availability…')
  const control = screen.getByRole('switch', { name: 'Allow remote access' })
  expect(control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true').toBe(
    true,
  )
  const settings = structuredClone(useSettingsStore.getState().settings)
  settings.remote.enabled = false
  act(() => useSettingsStore.setState({ loaded: true, settings }))
  expect(screen.getByRole('button', { name: 'This Mac can’t be connected to' })).toBeTruthy()
  expect(screen.getByText(/Remote access is off/)).toBeTruthy()
  fireEvent.click(control)
  await settle()
  expect(update).toHaveBeenCalledWith({ remoteDesktop: { enabled: false } })
})

it('keeps the independent automation switch available while screen sharing is off', async () => {
  const { settings, update: previous } = useSettingsStore.getState()
  const save = vi.fn(async () => {})
  useSettingsStore.setState({
    settings: { ...settings, remoteDesktop: { ...settings.remoteDesktop, enabled: false } },
    update: save,
  })
  try {
    await popover('This Mac can’t be connected to')
    const automation = screen.getByRole('switch', { name: 'Allow agent control' })
    fireEvent.click(automation)
    expect(save).toHaveBeenCalledWith({
      computerUse: { allowRemoteAgentAutomation: !settings.computerUse.allowRemoteAgentAutomation },
    })
    expect(screen.queryByRole('switch', { name: 'Share the clipboard' })).toBeNull()
  } finally {
    act(() => useSettingsStore.setState({ update: previous }))
  }
})
