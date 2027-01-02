import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LoginItemStatus, SettingsUpdate } from '@shared/ipc'
import type { RemoteDesktopEvent, RemoteDesktopHostStatus } from '@shared/remote-desktop'
import { DEFAULT_SETTINGS } from '@shared/settings'
import {
  clearRemoteDesktopHostStatusCache,
  useRemoteDesktopHostStatus,
} from '@renderer/features/remote-desktop/remote-desktop-client'
import { useRemoteDesktopRows } from '@renderer/features/remote-desktop/settings-rows'
import { ThisComputerStatusButton } from '@renderer/features/remote-desktop/this-computer-popover'
import { useGeneralSection } from '@renderer/features/settings/general-section-def'
import { useRemoteSection } from '@renderer/features/settings/remote-section-def'
import { Row, SectionBody } from '@renderer/features/settings/rows'
import { applyLanguage } from '@renderer/lib/i18n'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { useRemoteStore } from '@renderer/stores/remote'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettings, useViewStore } from '@renderer/stores/view'
import { seedStores, seedTopology, settle } from './fixtures'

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
const listeners = new Set<(event: RemoteDesktopEvent) => void>()
function onEvent(listener: (event: RemoteDesktopEvent) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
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
  seedTopology()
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
      remoteDesktop: { value: { request, onEvent } },
    }),
  })
})
afterEach(async () => {
  cleanup()
  await applyLanguage('en')
  listeners.clear()
  request.mockReset()
  login.mockReset()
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
const approved = { available: true, enabled: true, requiresApproval: false }

function keepAwake() {
  const settings = structuredClone(useSettingsStore.getState().settings)
  settings.remote.preventSleep = 'ac'
  useSettingsStore.setState({ settings })
}

async function showReadiness() {
  openSettings('remote')
  render(<Readiness />)
  await settle()
  return within(screen.getByRole('region', { name: 'When you’re away' }))
}

it.each(['login', 'desktop'])(
  'shows neutral checks on the first frame with %s back first',
  async (first) => {
    keepAwake()
    const startup = Promise.withResolvers<LoginItemStatus>()
    const screenCheck = Promise.withResolvers<RemoteDesktopHostStatus>()
    login.mockReturnValueOnce(startup.promise)
    request.mockReturnValueOnce(screenCheck.promise)
    openSettings('remote')
    const { container } = render(<Readiness />)
    const group = within(screen.getByRole('region', { name: 'When you’re away' }))
    const pending = (count: number) => {
      expect(container.querySelector('.text-warning')).toBeNull()
      expect(group.queryByText(connected)).toBeNull()
      expect(group.getAllByText('Checking…')).toHaveLength(count)
      expect(group.getAllByRole('button')).toHaveLength(1)
    }
    pending(2)
    const readLogin = () => act(async () => startup.resolve(approved))
    const readDesktop = () => act(async () => screenCheck.resolve(status))
    await (first === 'login' ? readLogin() : readDesktop())
    pending(1)
    expect(group.getByText('On')).toBeTruthy()
    await (first === 'login' ? readDesktop() : readLogin())
    expect(group.getByText(connected)).toBeTruthy()
  },
)

function desktopOff() {
  keepAwake()
  useSettingsStore.setState(({ settings }) => ({
    settings: { ...settings, remoteDesktop: { ...settings.remoteDesktop, enabled: false } },
  }))
  status.enabled = false
}

const noProgram = 'This build of Yuyu Code cannot share this computer’s screen.'
function expectDesktop(text: string) {
  const row = within(screen.getByText('Remote Desktop').closest<HTMLElement>('[data-setting-row]')!)
  expect(!!row.getByText(text).closest('.text-warning')).toBe(text !== 'Checking…')
  expect(!!row.queryByRole('button', { name: 'Go to setting' })).toBe(text === 'Off')
  expect(screen.queryByText(connected)).toBeNull()
}

for (const first of ['login', 'desktop']) {
  it.each(['installed', 'missing', 'failed'])(
    `checks the program before offering to turn on Remote Desktop (${first} first, %s)`,
    async (result) => {
      desktopOff()
      const startup = Promise.withResolvers<LoginItemStatus>()
      const probe = Promise.withResolvers<RemoteDesktopHostStatus>()
      login.mockReturnValueOnce(startup.promise)
      request.mockReturnValueOnce(probe.promise)
      openSettings('remote')
      render(<Readiness />)
      expectDesktop('Checking…')
      const readLogin = () => act(async () => startup.resolve(approved))
      const readDesktop = () =>
        act(async () => {
          if (result === 'failed') probe.reject(new Error('Unavailable'))
          else probe.resolve({ ...status, installed: result === 'installed' })
        })
      const final =
        result === 'failed' ? 'Couldn’t check' : result === 'missing' ? noProgram : 'Off'
      await (first === 'login' ? readLogin() : readDesktop())
      expectDesktop(first === 'login' ? 'Checking…' : final)
      await (first === 'login' ? readDesktop() : readLogin())
      expectDesktop(final)
      expect(request).toHaveBeenCalledExactlyOnceWith('remoteDesktop.probePermissions', {})
    },
  )
}

it('waits on reentry after Remote Desktop was not installed', async () => {
  desktopOff()
  request.mockResolvedValueOnce({ ...status, installed: false })
  await showReadiness()
  expectDesktop(noProgram)
  act(() => openSettings('general'))
  const probe = Promise.withResolvers<RemoteDesktopHostStatus>()
  request.mockReturnValueOnce(probe.promise)
  act(() => openSettings('remote'))
  expectDesktop('Checking…')
  await act(async () => probe.resolve(status))
  expectDesktop('Off')
})

it('discards an old desktop success on reopening the page and on reenabling the switch', async () => {
  keepAwake()
  const group = await showReadiness()
  expect(group.getByText(connected)).toBeTruthy()
  act(() => openSettings('general'))
  const second = Promise.withResolvers<RemoteDesktopHostStatus>()
  request.mockReturnValueOnce(second.promise)
  act(() => openSettings('remote'))
  await settle()
  expect(group.getByText('Checking…')).toBeTruthy()
  expect(group.queryByText(connected)).toBeNull()
  await act(async () => second.reject(new Error('Unavailable')))
  expect(group.getByText('Couldn’t check').closest('.text-warning')).toBeTruthy()
  expect(group.queryByText(connected)).toBeNull()
  const toggle = (enabled: boolean) =>
    act(() =>
      useSettingsStore.setState(({ settings }) => ({
        settings: { ...settings, remoteDesktop: { ...settings.remoteDesktop, enabled } },
      })),
    )
  const old = Promise.withResolvers<RemoteDesktopHostStatus>()
  request.mockReturnValueOnce(old.promise)
  toggle(false)
  const latest = Promise.withResolvers<RemoteDesktopHostStatus>()
  request.mockReturnValueOnce(latest.promise)
  toggle(true)
  expect(group.getByText('Checking…')).toBeTruthy()
  await act(async () => latest.resolve(status))
  await act(async () => old.reject(new Error('Late')))
  expect(group.getByText(connected)).toBeTruthy()
  expect(request).toHaveBeenCalledTimes(4)
})

it.each(['darwin', 'win32'])(
  'does not mistake %s plugin events for a successful check',
  async (platform) => {
    flags.platform = platform
    keepAwake()
    const probe = Promise.withResolvers<RemoteDesktopHostStatus>()
    request.mockReturnValueOnce(probe.promise)
    const group = await showReadiness()
    const event =
      platform === 'win32'
        ? status
        : {
            ...status,
            permissionsReady: false,
            permissions: { screenRecording: false, accessibility: false },
          }
    const emit = () =>
      act(() => {
        for (const listener of listeners) listener({ type: 'remoteDesktop.status', status: event })
      })
    expect(listeners.size).toBe(1)
    emit()
    expect(group.queryByText(connected)).toBeNull()
    expect(group.queryByRole('button', { name: 'Go to setting' })).toBeNull()
    await act(async () => probe.reject(new Error('Start failed')))
    emit()
    expect(group.getByText('Couldn’t check').closest('.text-warning')).toBeTruthy()
    expect(group.queryByRole('button', { name: 'Go to setting' })).toBeNull()
    expect(group.queryByText(connected)).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
    act(() => openSettings('general'))
    act(() => openSettings('remote'))
    await settle()
    expect(group.getByText(connected)).toBeTruthy()
    expect(request).toHaveBeenCalledTimes(2)
  },
)

it('uses the existing Mac permission poll to recover and skips ticks during a read', async () => {
  keepAwake()
  const probe = Promise.withResolvers<RemoteDesktopHostStatus>()
  request.mockReturnValueOnce(probe.promise)
  const group = await showReadiness()
  vi.useFakeTimers()
  try {
    act(() => {
      const missing = {
        ...status,
        permissionsReady: false,
        permissions: { screenRecording: false, accessibility: false },
      }
      for (const listener of listeners) listener({ type: 'remoteDesktop.status', status: missing })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => probe.reject(new Error('Start failed')))
    expect(group.getByText('Couldn’t check')).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(group.getByText(connected)).toBeTruthy()
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('only promises a connection while the remote access service is on', async () => {
  keepAwake()
  const group = await showReadiness()
  const running = useRemoteStore.getState().status!
  for (const state of [null, 'starting', 'off', 'failed', 'on', 'failed'] as const) {
    act(() => useRemoteStore.setState({ status: state && { ...running, state } }))
    expect(!!group.queryByText(connected), String(state)).toBe(state === 'on')
  }
  expect(request).toHaveBeenCalledTimes(1)
})

function GeneralLogin() {
  const section = useGeneralSection()
  return (
    <SectionBody
      section={{ ...section, rows: section.rows.filter((row) => row.id === 'open-at-login') }}
    />
  )
}

function missLoginRead(failure: string) {
  if (failure === 'rejected') login.mockRejectedValueOnce(new Error('Read failed'))
  else login.mockResolvedValueOnce({ ...approved, enabled: null })
  fireEvent.focus(window)
}

it.each(['rejected', 'null'])('keeps General approval after a %s login read', async (failure) => {
  openSettings('general')
  login.mockResolvedValueOnce({ ...approved, requiresApproval: true })
  render(<GeneralLogin />)
  await settle()
  expect(screen.getByText(/System Settings.*Login Items/)).toBeTruthy()
  const pending = Promise.withResolvers<LoginItemStatus>()
  login.mockReturnValueOnce(pending.promise)
  await act(async () => {
    useSettingsStore.setState(({ settings }) => ({
      settings: { ...settings, general: { ...settings.general, language: 'zh-CN' } },
    }))
    await applyLanguage('zh-CN')
  })
  const toggle = () => screen.getByRole('switch', { name: '开机自启动' })
  const stillAwaitingApproval = () => {
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(toggle().hasAttribute('disabled')).toBe(false)
    expect(screen.getByText(/系统设置.*登录项/)).toBeTruthy()
  }
  stillAwaitingApproval()
  missLoginRead(failure)
  await settle()
  stillAwaitingApproval()
  login.mockResolvedValueOnce({ ...approved, enabled: false })
  fireEvent.focus(window)
  await settle()
  await act(async () => pending.resolve(approved))
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(toggle().hasAttribute('disabled')).toBe(false)
  expect(screen.queryByText(/系统设置.*登录项/)).toBeNull()
  expect(login).toHaveBeenCalledTimes(4)
})

it.each(['rejected', 'null'])('keeps General off after a %s login read', async (failure) => {
  const settings = structuredClone(useSettingsStore.getState().settings)
  settings.general.openAtLogin = true
  useSettingsStore.setState({ settings })
  openSettings('general')
  login.mockResolvedValueOnce({ ...approved, enabled: false })
  render(<GeneralLogin />)
  await settle()
  const toggle = () => screen.getByRole('switch', { name: 'Open at login' })
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  missLoginRead(failure)
  await settle()
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(toggle().hasAttribute('disabled')).toBe(false)
  fireEvent.focus(window)
  await settle()
  expect(toggle().getAttribute('aria-checked')).toBe('true')
})

it('keeps General usable on an initial null and disables it when unavailable', async () => {
  openSettings('general')
  login.mockResolvedValueOnce({ ...approved, enabled: null })
  render(<GeneralLogin />)
  await settle()
  const toggle = () => screen.getByRole('switch', { name: 'Open at login' })
  expect(toggle().hasAttribute('disabled')).toBe(false)
  login.mockResolvedValueOnce({ ...approved, available: false, enabled: null })
  fireEvent.focus(window)
  await settle()
  expect(toggle().hasAttribute('disabled')).toBe(true)
})

it('keeps the login write error when the next system value is null', async () => {
  openSettings('general')
  render(<GeneralLogin />)
  await settle()
  update.mockRejectedValueOnce(new Error('Write failed'))
  login.mockResolvedValueOnce({ ...approved, enabled: null, error: 'Cannot change the login item' })
  fireEvent.click(screen.getByRole('switch', { name: 'Open at login' }))
  await settle()
  expect(screen.getByRole('alert').textContent).toBe('Cannot change the login item')
  expect(screen.getByRole('switch', { name: 'Open at login' }).getAttribute('aria-checked')).toBe(
    'true',
  )
})

it('reports a null login read in the summary after a success', async () => {
  keepAwake()
  const group = await showReadiness()
  expect(group.getByText(connected)).toBeTruthy()
  missLoginRead('null')
  await settle()
  expect(group.getByText('Couldn’t check').closest('.text-warning')).toBeTruthy()
  expect(group.queryByText(connected)).toBeNull()
})

it.each([true, false])(
  'refreshes General after a login write (success: %s) and ignores late reads',
  async (success) => {
    openSettings('general')
    render(<GeneralLogin />)
    await settle()
    if (!success) update.mockRejectedValueOnce(new Error('Write failed'))
    const pending = Promise.withResolvers<LoginItemStatus>()
    login.mockReturnValueOnce(pending.promise)
    const toggle = () => screen.getByRole('switch', { name: 'Open at login' })
    fireEvent.click(toggle())
    await settle()
    expect(update).toHaveBeenCalledExactlyOnceWith({ general: { openAtLogin: false } })
    expect(login).toHaveBeenCalledTimes(2)
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    act(() => openSettings('remote'))
    act(() => openSettings('general'))
    await settle()
    await act(async () => pending.resolve({ ...approved, enabled: false }))
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(toggle().hasAttribute('disabled')).toBe(false)
  },
)

it('waits for login approval and refreshes once on return without another screen probe', async () => {
  keepAwake()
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
  const pending = Promise.withResolvers<LoginItemStatus>()
  login.mockReturnValueOnce(pending.promise)
  fireEvent.focus(window)
  expect(group.getByText('Checking…').closest('.text-warning')).toBeNull()
  expect(group.queryByText(connected)).toBeNull()
  await act(async () => pending.reject(new Error('Unavailable')))
  expect(group.queryByText(connected)).toBeNull()
  expect(group.getByText('Couldn’t check').closest('.text-warning')).toBeTruthy()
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

it('only marks the login row when the system cannot read its value', async () => {
  keepAwake()
  login.mockResolvedValueOnce({ ...approved, enabled: null })
  const group = await showReadiness()
  expect(
    group
      .getByText('Couldn’t check')
      .closest('[data-setting-row]')
      ?.getAttribute('data-setting-row'),
  ).toBe('readiness-login')
  expect(group.queryByText(connected)).toBeNull()
  expect(group.getAllByRole('button')).toHaveLength(1)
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

it('keeps the permission status and focus while Mac permission polling rechecks', async () => {
  keepAwake()
  const missing: RemoteDesktopHostStatus = {
    ...status,
    permissions: { screenRecording: false, accessibility: true },
    permissionsReady: false,
  }
  const initial = Promise.withResolvers<RemoteDesktopHostStatus>()
  request.mockReturnValueOnce(initial.promise)
  const group = await showReadiness()
  const row = within(group.getByText('Remote Desktop').closest<HTMLElement>('[data-setting-row]')!)
  expect(row.getByText('Checking…')).toBeTruthy()
  vi.useFakeTimers()
  try {
    await act(async () => initial.resolve(missing))
    const button = row.getByRole('button', { name: 'Go to setting' })
    button.focus()
    expect(document.activeElement).toBe(button)
    const firstPoll = Promise.withResolvers<RemoteDesktopHostStatus>()
    request.mockReturnValueOnce(firstPoll.promise)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(request).toHaveBeenCalledTimes(2)
    expect(row.queryByText('Checking…')).toBeNull()
    expect(row.getByRole('button', { name: 'Go to setting' })).toBe(button)
    expect(document.activeElement).toBe(button)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(request).toHaveBeenCalledTimes(2)
    await act(async () => firstPoll.resolve({ ...missing }))
    expect(row.getByRole('button', { name: 'Go to setting' })).toBe(button)
    expect(document.activeElement).toBe(button)
    request.mockResolvedValueOnce({ ...status })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(group.getByText(connected)).toBeTruthy()
    expect(row.queryByRole('button', { name: 'Go to setting' })).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps the readiness login write error across rereads until login turns on', async () => {
  keepAwake()
  const off: LoginItemStatus = { available: true, enabled: false, requiresApproval: false }
  login.mockResolvedValueOnce(off)
  const group = await showReadiness()
  const row = within(
    group
      .getByText('Open Yuyu Code automatically at login')
      .closest<HTMLElement>('[data-setting-row]')!,
  )
  update.mockRejectedValueOnce(new Error('Permission denied'))
  const afterWrite = Promise.withResolvers<LoginItemStatus>()
  login.mockReturnValueOnce(afterWrite.promise)
  fireEvent.click(row.getByRole('button', { name: 'Turn on' }))
  await settle()
  await act(async () => afterWrite.resolve(off))
  expect(row.getByRole('alert').textContent).toBe('Permission denied')
  expect(row.getByRole('button', { name: 'Turn on' })).toBeTruthy()
  const onFocus = Promise.withResolvers<LoginItemStatus>()
  login.mockReturnValueOnce(onFocus.promise)
  fireEvent.focus(window)
  expect(row.getByRole('alert').textContent).toBe('Permission denied')
  await act(async () => onFocus.resolve(off))
  expect(row.getByRole('alert').textContent).toBe('Permission denied')
  login.mockResolvedValueOnce(approved)
  fireEvent.focus(window)
  await settle()
  expect(row.queryByRole('alert')).toBeNull()
  expect(group.getByText(connected)).toBeTruthy()
})

it('does not show a false login success when leaving mid-write and returning', async () => {
  keepAwake()
  const off: LoginItemStatus = { available: true, enabled: false, requiresApproval: false }
  login.mockResolvedValueOnce(off)
  const group = await showReadiness()
  const write = Promise.withResolvers<typeof DEFAULT_SETTINGS>()
  update.mockReturnValueOnce(write.promise)
  fireEvent.click(group.getByRole('button', { name: 'Turn on' }))
  act(() => openSettings('general'))
  await act(async () => {
    const current = useSettingsStore.getState().settings
    write.resolve({ ...current, general: { ...current.general, openAtLogin: true } })
  })
  const reentry = Promise.withResolvers<LoginItemStatus>()
  login.mockReturnValueOnce(reentry.promise)
  act(() => openSettings('remote'))
  expect(group.queryByText(connected)).toBeNull()
  const row = within(
    group
      .getByText('Open Yuyu Code automatically at login')
      .closest<HTMLElement>('[data-setting-row]')!,
  )
  expect(row.getByText('Checking…')).toBeTruthy()
  expect(row.queryByText('On')).toBeNull()
  await act(async () => reentry.resolve(off))
  expect(row.getByText('Off')).toBeTruthy()
  expect(group.queryByText(connected)).toBeNull()
})
