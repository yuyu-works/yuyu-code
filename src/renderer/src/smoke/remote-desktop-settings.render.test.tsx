import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RemoteDesktopHostStatus } from '@shared/remote-desktop'
import { DEFAULT_SETTINGS } from '@shared/settings'
import {
  clearRemoteDesktopHostStatusCache,
  useRemoteDesktopHostStatus,
} from '@renderer/features/remote-desktop/remote-desktop-client'
import { useRemoteDesktopRows } from '@renderer/features/remote-desktop/settings-rows'
import { ThisComputerStatusButton } from '@renderer/features/remote-desktop/this-computer-popover'
import { Row } from '@renderer/features/settings/rows'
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
const update = vi.fn(async () => {})
beforeEach(() => {
  flags.privacy = false
  flags.platform = 'darwin'
  seedStores()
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
  return useRemoteDesktopRows(true).map((row) => <Row key={row.id} row={row} />)
}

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
      expect(screen.getByText(/paste and drag files between computers/)).toBeTruthy()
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
