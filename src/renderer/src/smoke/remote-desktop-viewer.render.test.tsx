import { readFileSync } from 'node:fs'
import { PictureInPictureExitIcon } from '@hugeicons/core-free-icons'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hostSettingsPart } from '@shared/remote/host-admin'
import type { RemoteDesktopShortcuts, ShortcutPreset } from '@shared/remote-desktop-shortcuts'
import type { ScreenHandover } from '@shared/screen-window'
import { SIGNED_OUT, type AccountStatus } from '@shared/account'
import { useWebHostStore, type WebHost } from '@renderer/stores/web-host'
import { useAccountStore } from '@renderer/stores/account'
import { useHostsStore } from '@renderer/stores/hosts'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { WebSettings, type SettingsLink } from '@renderer/web/settings'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { DesktopCursor } from '@renderer/features/remote-desktop/desktop-cursor'
import {
  RemoteDesktopViewer,
  type RemoteDesktopViewerProps,
} from '@renderer/features/remote-desktop/remote-desktop-viewer'
import * as systemKeys from '@renderer/features/remote-desktop/use-system-keys'
import { ScreenRoot } from '@renderer/features/screen-window/screen-root'
import { applyLanguage } from '@renderer/lib/i18n'
import * as sessions from '@renderer/stores/remote-desktop-sessions'
import { createEmptySnapshot } from '@renderer/stores/remote-desktop-snapshot'
import * as topology from '@renderer/stores/topology'
import * as view from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const standalone = vi.hoisted(() => ({
  shortcuts: vi.fn(),
  target: vi.fn(async () => ({ hostId: 'studio', platform: 'darwin' })),
  shortcutAccount: vi.fn(async (): Promise<string | null | undefined> => null),
  taken: vi.fn(),
  failed: vi.fn(),
  giveBack: vi.fn(),
  onAskedBack: () => () => {},
  onHandBack: () => () => {},
  saveLastFrame: vi.fn(),
}))
vi.mock('@renderer/features/screen-window/api', () => ({ screenApi: { screen: standalone } }))

const flags = vi.hoisted(() => ({ privacy: false }))
vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  get PRIVACY_SCREEN() {
    return flags.privacy
  },
}))

const api = window.kettu
function mockApi(overrides: object) {
  const value = Object.assign(Object.create(api), overrides)
  Object.defineProperty(window, 'kettu', { value, configurable: true })
}

function mockShortcutHost(shortcuts?: object) {
  const request = vi.fn().mockResolvedValue({ remoteDesktop: { shortcuts } })
  const onSession = vi.fn(() => () => {})
  mockApi({ hosts: { request, onSession } })
  return request
}

const store = sessions.useRemoteDesktopSessionsStore
const initial = store.getState()
const initialMain = view.useViewStore.getState().main
const key = sessions.remoteDesktopSessionKey('studio')
type Snapshot = sessions.RemoteDesktopSessionSnapshot
const button = (name: string | RegExp) => screen.getByRole('button', { name })

beforeEach(() => {
  useAccountStore.setState({ status: SIGNED_OUT })
  standalone.taken.mockClear()
  standalone.shortcuts.mockReset()
  standalone.shortcutAccount.mockResolvedValue('owner')
  flags.privacy = false
  applyLanguage('en')
  seedStores()
  vi.spyOn(sessions, 'attachRemoteDesktopViewer').mockReturnValue(undefined)
  vi.spyOn(sessions, 'detachRemoteDesktopViewer').mockReturnValue(undefined)
})

afterEach(() => {
  cleanup()
  for (const key of Object.keys(localStorage))
    if (key.startsWith('rd.shortcuts.')) localStorage.removeItem(key)
  vi.restoreAllMocks()
  Object.defineProperty(window, 'kettu', { value: api, configurable: true })
  store.setState(initial, true)
  view.useViewStore.setState({ main: initialMain })
  useWebHostStore.setState({ host: null, actions: null })
  vi.unstubAllGlobals()
  applyLanguage('en')
})

function liveScreen(host: string | null = 'studio', name = 'Studio'): Snapshot {
  return {
    ...createEmptySnapshot(sessions.remoteDesktopSessionKey(host), host, name, 'jpeg'),
    phase: 'live',
    attached: true,
    hasFirstFrame: true,
    shortcutFrame: true,
    viewerId: 'viewer',
    mode: 'control',
    routeKind: 'p2p',
  }
}

function mount(update: Partial<Snapshot> = {}, props: Partial<RemoteDesktopViewerProps> = {}) {
  const { hostId = 'studio', name } = props
  const id = sessions.remoteDesktopSessionKey(hostId)
  store.setState({ byKey: { [id]: { ...liveScreen(hostId, name), ...update } } })
  return render(
    <TooltipProvider>
      <RemoteDesktopViewer hostId="studio" name="Studio" routeKind="relay" {...props} />
    </TooltipProvider>,
  )
}

function patch(update: Partial<Snapshot>) {
  act(() => {
    store.setState({ byKey: { [key]: { ...store.getState().byKey[key]!, ...update } } })
  })
}

async function narrow() {
  const header = document.querySelector('header')!
  Object.defineProperty(header, 'clientWidth', { value: 120 })
  Object.defineProperty(header.querySelector('.k-rd-header__right'), 'offsetWidth', { value: 160 })
  patch({ fps: 23 })
  fireEvent.keyDown(button('More'), { key: 'ArrowDown' })
  await settle()
  return screen.getByRole('menu')
}

function renderViewerStyles() {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  render(<style>{read('../features/remote-desktop/remote-desktop-viewer.css')}</style>)
}

it('keeps the same gap from the back divider to the host name when folded', () => {
  const { container } = mount(
    {},
    {
      barStart: (
        <div className="k-rd-header__start">
          <i className="k-rd-div" />
        </div>
      ),
    },
  )
  renderViewerStyles()
  const bar = container.querySelector('header')!
  bar.style.setProperty('--space-2', '8px')
  const start = bar.querySelector('.k-rd-header__start')!
  const divider = start.querySelector('.k-rd-div')!
  const gap = () =>
    parseFloat(getComputedStyle(bar).gap) +
    parseFloat(getComputedStyle(start).marginRight) +
    parseFloat(getComputedStyle(divider).marginRight)
  expect(gap()).toBe(12)
  bar.dataset.fold = 'status'
  expect(gap()).toBe(12)
})

it('keeps only the diagnostics icon until a picture is available and after it ends', () => {
  renderViewerStyles()
  mount({ phase: 'connecting', hasFirstFrame: false, fps: 0 })
  const stats = button('Stream diagnostics')
  function expectIconOnly() {
    expect(stats.textContent).toBe('')
    expect(stats.hasAttribute('aria-description')).toBe(false)
    expect(getComputedStyle(stats.querySelector('svg')!).display).toBe('block')
  }
  expectIconOnly()
  patch({ phase: 'p2p' })
  expectIconOnly()
  patch({ phase: 'live' })
  expectIconOnly()
  patch({ hasFirstFrame: true, fps: 30 })
  expect(stats.textContent).toContain('30 fps')
  expect(getComputedStyle(stats.querySelector('svg')!).display).toBe('none')
  patch({ phase: 'closed', fps: 0 })
  expectIconOnly()
  patch({ phase: 'error' })
  expectIconOnly()
  fireEvent.click(stats)
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it.each(['reconnecting', 'reconnecting-p2p'] as const)(
  'keeps the painted canvas visible during %s and until the next frame',
  (phase) => {
    const { container } = mount({ routeKind: 'rd-relay', nodeName: 'North' })
    const canvas = container.querySelector('canvas')!
    patch({
      phase,
      heldFrame: true,
      hasFirstFrame: false,
      lastFrameDataUrl: 'data:image/jpeg;base64,AA==',
    })
    expect(screen.getByText('Reconnecting…')).toBeTruthy()
    expect(screen.getByText('Video via North')).toBeTruthy()
    expect(container.querySelector('.k-rd-overlay, .k-rd-poster')).toBeNull()
    expect(canvas.hasAttribute('data-remote-control')).toBe(false)
    expect(button('Disconnect').hasAttribute('disabled')).toBe(false)
    patch({ phase: 'live' })
    expect(screen.getByText('Reconnecting…')).toBeTruthy()
    expect(container.querySelector('canvas')).toBe(canvas)
    patch({ hasFirstFrame: true, heldFrame: false, lastFrameDataUrl: null })
    expect(screen.queryByText('Reconnecting…')).toBeNull()
    expect(canvas.hasAttribute('data-remote-control')).toBe(true)
  },
)

it('distinguishes the session from the video path and opens routing and measurement tools', async () => {
  const settings = vi.spyOn(view, 'openSettingsRow').mockReturnValue(undefined)
  const measure = vi.spyOn(topology, 'openTopology').mockReturnValue(undefined)
  mount({ rttMs: 47, fps: 30, droppedFrames: 9 }, { sessionRoute: 'LAN Direct' })
  const stats = button('Stream diagnostics')
  expect(stats.textContent).toContain('P2P Direct')
  expect(stats.querySelector('.k-rd-stats__dot')).toBeNull()
  expect(stats.getAttribute('aria-description')).toContain('47 ms')
  expect(stats.textContent).toContain('30 fps')
  patch({ routeKind: 'rd-relay', nodeName: 'South' })
  fireEvent.click(stats)
  const hud = within(screen.getByRole('dialog'))
  expect(hud.getByText('Video via South')).toBeTruthy()
  expect(hud.getByText('LAN Direct')).toBeTruthy()
  expect(hud.getByText('9')).toBeTruthy()
  fireEvent.click(button('Dedicated route'))
  await settle()
  expect(settings).toHaveBeenCalledWith('remote', null, 'relay-overrides')
  fireEvent.click(stats)
  fireEvent.click(button('Speed test'))
  await settle()
  expect(measure).toHaveBeenCalledWith({ details: true })
})

it('requires a decision before using a sponsored node and shows the failed routes', async () => {
  const answer = vi.fn()
  const { container } = mount({
    phase: 'connecting',
    hasFirstFrame: false,
    relayConsent: { nodeName: 'East', answer },
  })
  await settle()
  expect(screen.getByText('Use the sponsored node East?')).toBeTruthy()
  expect(container.querySelector('.k-rd-stats')?.textContent).toBe('')
  expect(answer).not.toHaveBeenCalled()
  fireEvent.click(button('Use sponsored nodes'))
  expect(answer).toHaveBeenCalledExactlyOnceWith(true)
  patch({
    phase: 'error',
    relayConsent: undefined,
    viewerError: {
      code: 'restricted',
      message: '',
      relayReason: 'busy',
      nodeName: 'East',
      directReason: 'unavailable',
      p2pReason: 'timeout',
    },
  })
  expect(screen.getByText(/East has reached/)).toBeTruthy()
  expect(screen.getByText(/Skipped the direct connection/)).toBeTruthy()
  expect(screen.getByText(/Direct P2P connection timed out/)).toBeTruthy()
})

it('names the fallback relay only once when a connection fails in Chinese', () => {
  applyLanguage('zh-CN')
  mount({ phase: 'error', viewerError: { code: 'restricted', message: '', relayReason: 'failed' } })
  expect(
    screen.getByText('连接 当前中继节点 失败。请重试，或改用同一局域网、VPN 或自建中继。'),
  ).toBeTruthy()
})

it('shows wake progress on a stationary tap without waiting for pointer motion', () => {
  applyLanguage('zh-CN')
  const { container } = mount({
    hasFirstFrame: false,
    notice: { code: 'display_asleep', message: '' },
  })
  const canvas = container.querySelector('canvas')!
  expect(screen.getByText(/移动鼠标/)).toBeTruthy()
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1 })
  expect(screen.getByText('正在等电脑亮屏…')).toBeTruthy()
  fireEvent.pointerUp(canvas, { button: 0, pointerId: 1 })
})

it('marks the agent control warning with an icon', () => {
  mount({ agentOperator: { sessionId: 'agent', agentName: 'Scout' } })
  const banner = screen.getByText(/Scout is using Computer Use/).closest('[role="status"]')!
  expect(banner.getAttribute('data-tone')).toBe('warning')
  expect(banner.querySelector('svg')).toBeTruthy()
})

it('shows wake progress, a display wait, and the localized first-frame timeout', () => {
  applyLanguage('zh-CN')
  const { container } = mount({
    hasFirstFrame: false,
    notice: { code: 'display_asleep', message: '' },
  })
  expect(screen.getByText(/移动鼠标/)).toBeTruthy()
  fireEvent.pointerMove(container.querySelector('canvas')!)
  expect(screen.getByText('正在等电脑亮屏…')).toBeTruthy()
  patch({ notice: { code: 'display_waiting', message: '' } })
  expect(screen.getByText('正在等待这块显示器的画面…')).toBeTruthy()
  patch({ phase: 'error', viewerError: { code: 'frame_timeout', message: 'Raw message' } })
  expect(screen.getByText('未能及时收到画面，请重试。')).toBeTruthy()
})

it('commits composed text once and discards an unfinished word on a display change', () => {
  const send = vi.spyOn(sessions, 'sendRemoteDesktopInput')
  const { container } = mount()
  const input = container.querySelector('textarea')!
  // happy-dom aliases CompositionEvent to Event, which ignores the data initializer.
  const compose = (type: string, data: string) =>
    fireEvent(input, Object.assign(new Event(type, { bubbles: true }), { data }))
  compose('compositionstart', '')
  compose('compositionend', '你好')
  expect(send).toHaveBeenCalledExactlyOnceWith('studio', { kind: 'text', text: '你好' })
  compose('compositionstart', 'ni')
  expect(input.hasAttribute('data-composing')).toBe(true)
  patch({ activeDisplayIndex: 1 })
  expect(input.hasAttribute('data-composing')).toBe(false)
  compose('compositionend', '你')
  expect(send).toHaveBeenCalledTimes(1)
})

async function click(item: string | HTMLElement) {
  fireEvent.click(typeof item === 'string' ? button(item) : item)
  await settle()
}

async function shortcutMenu() {
  fireEvent.keyDown(document.querySelector('.k-rd-bar-shortcuts')!, { key: 'ArrowDown' })
  await settle()
  return within(screen.getByRole('menu'))
}

it('opens the controlled computer’s list, keeps menu keys local and returns focus after sending', async () => {
  const request = mockShortcutHost({})
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  const keyboard = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  mount({}, { hostPlatform: 'darwin' })
  drawCurrentCanvas()
  const menu = await shortcutMenu()
  expect(request).toHaveBeenCalledWith('studio', 'settings.get', undefined)
  expect(menu.getByText('Send to Studio')).toBeTruthy()
  expect(menu.getByText('⌘⇥')).toBeTruthy()
  expect(menu.getAllByRole('menuitem')).toHaveLength(6)
  const stage = document.querySelector('.k-rd-stage')!
  fireEvent.keyDown(stage, { key: 'a', code: 'KeyA' })
  fireEvent.keyUp(stage, { key: 'a', code: 'KeyA' })
  expect(keyboard).not.toHaveBeenCalled()
  await click(menu.getByText('Switch app'))
  expect(send).toHaveBeenCalledWith('studio', { code: 'Tab', modifiers: ['meta'] }, 'mac')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(stage.contains(document.activeElement)).toBe(true)
})

it('disables sending on a watched screen and after losing the connection', async () => {
  mockShortcutHost({ windows: [{ id: 'closeWindow' }] })
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  mount({ mode: 'view' }, { hostPlatform: 'linux' })
  const menu = await shortcutMenu()
  const close = menu.getByRole('menuitem', { name: /Close window/ })
  expect(close.textContent).toContain('Alt+F4')
  expect(close.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(close)
  patch({ mode: 'control', phase: 'closed' })
  fireEvent.click(close)
  expect(send).not.toHaveBeenCalled()
})

it('edits a standalone screen’s own list and tries a chord without recording it as input', async () => {
  let saved = [{ id: 'save' }]
  standalone.shortcuts.mockImplementation(async (items?: { id: string }[]) => {
    if (items) saved = items
    return { mac: saved }
  })
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  const keyboard = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  mountScreen()
  drawCurrentCanvas()
  const menu = await shortcutMenu()
  expect(menu.getByText('⌘S')).toBeTruthy()
  await click(menu.getByText('Edit shortcuts…'))
  const dialog = within(screen.getByRole('dialog'))
  await click('Remove Save')
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([])
  await click('Copy')
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([{ id: 'copy' }])
  fireEvent.click(button('Create shortcut'))
  fireEvent.click(button('⌘'))
  fireEvent.click(button('⇥'))
  fireEvent.click(button('Try it'))
  expect(send).toHaveBeenCalledWith('studio', { code: 'Tab', modifiers: ['meta'] }, 'mac')
  const record = button('Record shortcut')
  fireEvent.click(record)
  fireEvent.keyDown(record, { code: 'KeyK', key: 'K', shiftKey: true, metaKey: true })
  expect(keyboard).not.toHaveBeenCalled()
  expect(dialog.getByText('⇧⌘K')).toBeTruthy()
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Commit' } })
  await click('Add')
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([
    { id: 'copy' },
    {
      id: expect.stringMatching(/^u-[a-z0-9]{8}$/),
      name: 'Commit',
      key: { code: 'KeyK', modifiers: ['shift', 'meta'] },
    },
  ])
  expect(dialog.getByText('Commit')).toBeTruthy()
})

function webHost(id: string) {
  const host = { id, account: 'host-owner', connection: { state: 'online', peer: true } } as WebHost
  act(() => useWebHostStore.setState({ host }))
}

function mockWeb(part?: ReturnType<typeof hostSettingsPart>) {
  webHost('primary')
  const web = new WebSettings(null)
  const request = vi.fn().mockResolvedValue(part)
  web.attach({ request, onState: () => () => {}, onAdminEvent: () => () => {} })
  web.takeHost(part ?? hostSettingsPart(DEFAULT_SETTINGS))
  const getShortcuts = vi.fn(async () => part && (await web.get()).remoteDesktop.shortcuts)
  mockApi({ client: 'web', hosted: !part, settings: web, remoteDesktop: { getShortcuts } })
  return { web, request, getShortcuts }
}

it('sends intercepted keys and reorders the primary web host list through WebSettings', async () => {
  const part = hostSettingsPart(DEFAULT_SETTINGS)
  part.remoteDesktop!.shortcuts = { windows: [{ id: 'switchApp' }, { id: 'copy' }] }
  const { web, request } = mockWeb(part)
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  mount({ viewerId: 'web' }, { hostId: null, hostPlatform: 'win32', routeKind: 'direct' })
  drawCurrentCanvas()
  const menu = await shortcutMenu()
  expect(menu.getByText('Alt+Tab')).toBeTruthy()
  await click(menu.getByText('Switch app'))
  expect(send).toHaveBeenCalledWith(null, { code: 'Tab', modifiers: ['alt'] }, 'windows')
  await editList()
  fireEvent.keyDown(button('Reorder Copy'), { key: 'ArrowUp', altKey: true })
  await settle()
  expect(request).toHaveBeenCalledWith('settings.update', {
    patch: { remoteDesktop: { shortcuts: { windows: [{ id: 'copy' }, { id: 'switchApp' }] } } },
  })
  const newer = structuredClone(part)
  newer.remoteDesktop!.shortcuts = { windows: [{ id: 'search' }] }
  act(() => web.takeHost(newer))
  await settle()
  expect(button('Remove Search')).toBeTruthy()
})

async function webShortcutViewer(...cached: ShortcutPreset[]) {
  vi.stubGlobal('__KETTU_HOSTED__', false)
  for (const key of ['__KETTU_ACCOUNT_URL__', '__KETTU_RELAY_URL__', '__KETTU_REGION_KEYS__'])
    vi.stubGlobal(key, '')
  const { webApi } = await import('@renderer/web/api')
  const web = new WebSettings(null)
  const table = (...ids: ShortcutPreset[]) => {
    const part = structuredClone(hostSettingsPart(DEFAULT_SETTINGS))
    part.remoteDesktop!.shortcuts = macFile(...ids).remoteDesktop.shortcuts
    return part
  }
  const request = vi.fn().mockResolvedValue(table('copy'))
  const onState = vi.fn<SettingsLink['onState']>(() => () => {})
  const onAdminEvent = vi.fn<SettingsLink['onAdminEvent']>(() => () => {})
  const link = { request, onState, onAdminEvent, onMessage: () => () => {} }
  web.attach(link)
  const admin = onAdminEvent.mock.lastCall![0]
  const state = onState.mock.lastCall![0]
  const change = (...ids: ShortcutPreset[]) =>
    admin({ type: 'settings.changed', settings: table(...ids) })
  change(...cached)
  const { settings, remoteDesktop } = webApi(link as never, web, {
    id: 'primary',
    address: null,
    known: { name: 'Computer', deviceName: 'Browser' },
    storage: null,
    forget: async () => {},
  })
  webHost('primary')
  mockApi({ client: 'web', hosted: false, settings, remoteDesktop })
  mount({ viewerId: 'web' }, { hostId: null, hostPlatform: 'darwin', routeKind: 'direct' })
  return { request, table, change, state, settings }
}

it.each(['same', 'changed', 'normal', 'both fail'])(
  'R5 web recovery %s reads once',
  async (mode) => {
    const { request, table } = await webShortcutViewer('copy')
    await editList()
    expect(button('Remove Copy')).toBeTruthy()
    request.mockClear().mockRejectedValueOnce(new Error('Write failed'))
    const host = mode === 'same' ? table('copy') : table('copy', 'search')
    request.mockResolvedValue(host)
    if (mode === 'both fail') request.mockRejectedValueOnce(new Error('Read failed'))
    else request.mockResolvedValueOnce(host)
    if (mode !== 'normal') request.mockRejectedValueOnce(new Error('Unexpected second read'))
    await click('Save')
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'settings.update',
      'settings.get',
    ])
    if (mode === 'both fail') {
      expect(screen.queryByRole('alert')).toBeNull()
      expect(button(/Couldn’t load shortcuts.*Retry/)).toBeTruthy()
    } else {
      expect(screen.getByRole('alert').textContent).toContain('Couldn’t save')
      expect(button('Remove Copy')).toBeTruthy()
      if (mode !== 'same') expect(button('Remove Search')).toBeTruthy()
    }
  },
)

it.each([true, false])('R5 web menu after background failure (changed=%s)', async (changed) => {
  const cached: ShortcutPreset[] = changed ? ['copy'] : ['copy', 'save']
  const { request, table, state } = await webShortcutViewer(...cached)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  request.mockRejectedValueOnce(new Error('Offline'))
  state({ kind: 'connected', welcome: {} as never })
  await settle()
  log.mockRestore()
  request
    .mockClear()
    .mockResolvedValueOnce(table('copy', 'save'))
    .mockRejectedValueOnce(new Error('Unexpected second read'))
  const menu = await shortcutMenu()
  expect(request.mock.calls).toEqual([['settings.get', undefined]])
  expect(menu.getByText('Save')).toBeTruthy()
  expect(menu.queryByText(/Retry/)).toBeNull()
})

it.each(['first get fails', 'second get fails', 'success'])(
  'R5 foreground web editor %s',
  async (mode) => {
    const { request, table } = await webShortcutViewer('copy')
    await editList()
    request.mockClear().mockResolvedValue(table('copy', 'search'))
    if (mode === 'first get fails') request.mockRejectedValueOnce(new Error('Read failed'))
    if (mode === 'second get fails')
      request
        .mockResolvedValueOnce(table('copy', 'search'))
        .mockRejectedValueOnce(new Error('Unexpected second read'))
    await focusScreen()
    expect(request.mock.calls).toEqual([['settings.get', undefined]])
    expect(!!screen.queryByRole('button', { name: /Retry/ })).toBe(mode === 'first get fails')
    expect(!!screen.queryByRole('button', { name: 'Remove Search' })).toBe(
      mode !== 'first get fails',
    )
  },
)

it('keeps edits for an older computer on this device and lets a new host list replace them', async () => {
  const request = mockShortcutHost()
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  const legacy = mount({}, { hostPlatform: 'darwin' })
  await editList()
  await click('Remove Copy')
  await click('Save')
  expect(request.mock.calls.every(([, method]) => method === 'settings.get')).toBe(true)
  legacy.unmount()
  mount({}, { hostPlatform: 'darwin' })
  drawCurrentCanvas()
  const next = await shortcutMenu()
  expect(next.queryByText('Copy')).toBeNull()
  await click(next.getByText('Save'))
  expect(send).toHaveBeenCalledWith('studio', { code: 'KeyS', modifiers: ['meta'] }, 'mac')
  request.mockResolvedValueOnce(macFile('paste'))
  const upgraded = await shortcutMenu()
  expect(upgraded.queryByText('Save')).toBeNull()
  expect(upgraded.getByText('Paste')).toBeTruthy()
})

type HostRequest = ReturnType<typeof mockShortcutHost>

function delayWrite(request: HostRequest, result: string, ...ids: string[]) {
  const gate = Promise.withResolvers<object>()
  request.mockClear().mockReturnValueOnce(gate.promise)
  return async () => {
    await act(async () => {
      if (result === 'success') gate.resolve(macFile(...ids))
      else gate.reject(new Error('Rejected'))
    })
    await settle()
  }
}

it.each(['success', 'failure'])(
  'locks the whole list and rereads on settings changes during write %s',
  async (result) => {
    const { request } = await editMac('copy', 'save')
    const finish = delayWrite(request, result, 'save', 'copy')
    request.mockResolvedValue(macFile('save', 'copy', 'search'))
    fireEvent.keyDown(button('Reorder Save'), { key: 'ArrowUp', altKey: true })
    const controls = ['Reorder Copy', 'Remove Copy', 'Paste', 'Create shortcut']
    const locked = controls.every((name) => button(name).hasAttribute('disabled'))
    const spinner = screen.getByRole('dialog').querySelector('[role="status"]')
    fireEvent.click(button('Paste'))
    fireEvent.keyDown(button('Reorder Copy'), { key: 'ArrowDown', altKey: true })
    publishShortcuts(['undo'])
    const calls = request.mock.calls.length
    await finish()
    expect(!!screen.queryByRole('alert')).toBe(result === 'failure')
    expect(locked).toBe(true)
    expect(spinner).toBeTruthy()
    expect(calls).toBe(1)
    expect(writes(request)).toEqual([['save', 'copy']])
    expect(request).toHaveBeenLastCalledWith('studio', 'settings.get', undefined)
    expect(button('Remove Search')).toBeTruthy()
    expect(button('Paste').hasAttribute('disabled')).toBe(false)
  },
)

it.each([true, false])(
  'retries only the read and rolls a failed edit back to the host list (can refresh: %s)',
  async (canRefresh) => {
    const request = mockShortcutHost({ mac: [] })
    request.mockRejectedValueOnce(new Error('Disconnected'))
    mount({}, { hostPlatform: 'darwin' })
    const menu = await shortcutMenu()
    expect(menu.queryByText('Copy')).toBeNull()
    await click(menu.getByText(/Retry/))
    await click(menu.getByText('Edit shortcuts…'))
    request.mockRejectedValueOnce(new Error('Unavailable'))
    if (!canRefresh) request.mockRejectedValueOnce(new Error('Read unavailable'))
    await click('Copy')
    if (canRefresh) {
      expect(screen.getByRole('alert').textContent).toContain('Couldn’t save. Try again.')
      expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull()
    } else await retryShortcutRead()
    expect(writes(request)).toEqual([['copy']])
    expect(screen.queryByRole('button', { name: 'Remove Copy' })).toBeNull()
    await click('Copy')
    expect(request).toHaveBeenLastCalledWith('studio', 'settings.update', {
      patch: macFile('copy'),
    })
    expect(screen.queryByRole('alert')).toBeNull()
  },
)

async function retryShortcutRead() {
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.queryByRole('alert')).toBeNull()
  expect(dialog.queryByRole('button', { name: /Remove |Create shortcut|^Undo$/ })).toBeNull()
  await click(dialog.getByRole('button', { name: /Couldn’t load shortcuts.*Retry/ }))
}

it.each([true, false])(
  'R4 push with write and read both failing (push=%s) waits for a fresh list',
  async (push) => {
    const { request } = await editMac('copy')
    const finish = delayWrite(request, 'failure')
    request.mockRejectedValueOnce(new Error('Read failed'))
    await click('Save')
    const ids = push ? ['copy', 'search'] : ['copy']
    if (push) publishShortcuts(ids)
    await finish()
    expect(request.mock.calls.map(([, method]) => method)).toEqual([
      'settings.update',
      'settings.get',
    ])
    request.mockResolvedValue(macFile(...ids))
    await retryShortcutRead()
    expect(writes(request)).toEqual([['copy', 'save']])
    if (push) expect(button('Remove Search')).toBeTruthy()
    await click('Undo')
    expect(writes(request)).toEqual([
      ['copy', 'save'],
      [...ids, 'undo'],
    ])
  },
)

function drawCurrentCanvas() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never)
  const sink = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![2]
  act(() => {
    expect(sink.drawFrame({} as ImageBitmap, 640, 480)).toBe(true)
  })
}

async function editList() {
  await click((await shortcutMenu()).getByText('Edit shortcuts…'))
}

it('blocks unreliable Ctrl chords in both the old Mac menu and Try it', async () => {
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  mockShortcutHost({
    mac: [
      { id: 'inputSource' },
      { id: 'copy' },
      { id: 'u-12345678', name: 'Close', key: { code: 'KeyW', modifiers: ['ctrl'] } },
    ],
  })
  mount({}, { hostPlatform: 'darwin' })
  drawCurrentCanvas()
  const menu = await shortcutMenu()
  for (const name of [/Input source/, /Close/]) {
    const row = menu.getByRole('menuitem', { name })
    expect(row.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(row)
  }
  expect(menu.getByRole('menuitem', { name: /Copy/ }).getAttribute('aria-disabled')).not.toBe(
    'true',
  )
  expect(menu.getAllByText(/older version.*⌃/i).length).toBeGreaterThan(0)
  await click(menu.getByText('Edit shortcuts…'))
  fireEvent.click(button('Create shortcut'))
  fireEvent.click(button('⌃'))
  fireEvent.click(button('Space'))
  expect(button('Try it').hasAttribute('disabled')).toBe(true)
  expect(screen.getByText(/older version.*⌃/i)).toBeTruthy()
  fireEvent.click(button('Try it'))
  expect(send).not.toHaveBeenCalled()
  patch({ capabilities: ['input.literal'] })
  fireEvent.click(button('Try it'))
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'studio',
    { code: 'Space', modifiers: ['ctrl'] },
    'mac',
  )
})

it('waits for the current canvas and disables sending on permission loss even after a frame', async () => {
  mockShortcutHost({})
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  mount({ lastFrameDataUrl: 'data:image/jpeg;base64,AA==' }, { hostPlatform: 'darwin' })
  const menu = await shortcutMenu()
  const copy = menu.getByRole('menuitem', { name: /Copy/ })
  expect(copy.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(copy)
  expect(send).not.toHaveBeenCalled()
  drawCurrentCanvas()
  expect(copy.getAttribute('aria-disabled')).not.toBe('true')
  patch({ notice: { code: 'permission_lost', message: '' } })
  expect(copy.getAttribute('aria-disabled')).toBe('true')
  await click(menu.getByText('Edit shortcuts…'))
  fireEvent.click(button('Create shortcut'))
  fireEvent.click(button('⇥'))
  expect(button('Try it').hasAttribute('disabled')).toBe(true)
  patch({ notice: null, activeDisplayIndex: 1, shortcutFrame: false })
  expect(button('Try it').hasAttribute('disabled')).toBe(true)
  fireEvent.click(button('Try it'))
  expect(send).not.toHaveBeenCalled()
  drawCurrentCanvas()
  patch({ shortcutFrame: true })
  fireEvent.click(button('Try it'))
  expect(send).toHaveBeenCalledTimes(1)
})

it('announces the recording, blocks a partial replacement and restores the previous chord on cancel', async () => {
  const request = mockShortcutHost({})
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  mount({}, { hostPlatform: 'darwin' })
  drawCurrentCanvas()
  await editList()
  fireEvent.click(button('Create shortcut'))
  const record = button(/Record shortcut/)
  fireEvent.click(record)
  fireEvent.keyDown(record, { key: 'w', code: 'KeyW', metaKey: true })
  const description = () =>
    document.getElementById(record.getAttribute('aria-describedby')!)?.textContent
  expect(description()).toContain('Command + W')
  for (const cancel of ['blur', 'escape']) {
    fireEvent.click(record)
    fireEvent.keyDown(record, { key: 'Shift', code: 'ShiftLeft', shiftKey: true })
    expect(record.getAttribute('aria-pressed')).toBe('true')
    expect(description()).toContain('Recording Shift')
    expect(button('Try it').hasAttribute('disabled')).toBe(true)
    expect(button('Add').hasAttribute('disabled')).toBe(true)
    fireEvent.click(button('Try it'))
    fireEvent.click(button('Add'))
    expect(send).not.toHaveBeenCalled()
    expect(request.mock.calls.some(([, method]) => method === 'settings.update')).toBe(false)
    if (cancel === 'blur') fireEvent.blur(record)
    else fireEvent.keyDown(record, { key: 'Escape', code: 'Escape' })
    expect(record.getAttribute('aria-pressed')).toBe('false')
    expect(description()).toContain('Recorded Command + W')
    expect(record.textContent).toContain('⌘W')
    expect(button('Try it').hasAttribute('disabled')).toBe(false)
    expect(button('Add').hasAttribute('disabled')).toBe(false)
  }
  fireEvent.click(record)
  fireEvent.keyDown(record, { key: 'k', code: 'KeyK', shiftKey: true, metaKey: true })
  expect(description()).toContain('Shift + Command + K')
  fireEvent.click(button('Try it'))
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'studio',
    { code: 'KeyK', modifiers: ['shift', 'meta'] },
    'mac',
  )
  fireEvent.click(record)
  expect(button('Try it').hasAttribute('disabled')).toBe(true)
  await click('Close')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(send).toHaveBeenCalledOnce()
  expect(request.mock.calls.some(([, method]) => method === 'settings.update')).toBe(false)
})

function account(id?: string | null, manageUrl?: string) {
  const signedIn = { state: 'signed-in', account: { id }, manageUrl } as AccountStatus
  const status = id === undefined ? null : id === null ? SIGNED_OUT : signedIn
  act(() => useAccountStore.setState({ status }))
}

it('isolates old-host lists across account changes and waits for the signed-in identity', async () => {
  const request = mockShortcutHost()
  const site = 'https://one.example/account'
  account('one', site)
  mount({}, { hostPlatform: 'darwin' })
  await editList()
  await click('Save')
  await click('Close')
  account(undefined)
  const read = vi.spyOn(Storage.prototype, 'getItem')
  await shortcutMenu()
  expect(read.mock.calls.some(([key]) => key.startsWith('rd.shortcuts.'))).toBe(false)
  expect(screen.queryByText('Save')).toBeNull()
  account('one', 'https://two.example/account')
  await settle()
  expect(screen.queryByText('Save')).toBeNull()
  for (const id of ['two', null, 'one']) {
    account(id, site)
    await settle()
    expect(!!screen.queryByText('Save')).toBe(id === 'one')
  }
  expect(request.mock.calls.every(([, method]) => method === 'settings.get')).toBe(true)
})

function renderScreen(options: Partial<ScreenHandover> = {}) {
  const target: ScreenHandover = {
    hostId: 'studio',
    hostName: 'Studio',
    mode: 'control',
    quality: 'auto',
    routeKind: 'p2p',
    ...options,
  }
  return render(
    <TooltipProvider>
      <ScreenRoot target={target} />
    </TooltipProvider>,
  )
}

async function focusScreen() {
  fireEvent.focus(window)
  await settle()
}

function mountScreen() {
  const result = renderScreen({ platform: 'darwin', routeKind: 'direct' })
  patch({ ...liveScreen(), viewerId: 'v' })
  return result
}

it('partitions the hosted web fallback by the viewer account and the primary computer', async () => {
  const { request } = mockWeb()
  account('a')
  webHost('first')
  mount(
    { viewerId: 'web' },
    { hostId: null, name: 'Old', hostPlatform: 'darwin', routeKind: 'direct' },
  )
  await editList()
  await click('Save')
  for (const [id, host] of [
    ['b', 'first'],
    ['a', 'second'],
    ['a', 'first'],
  ]) {
    account(id)
    webHost(host)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    await editList()
    expect(!!screen.queryByRole('button', { name: 'Remove Save' })).toBe(
      id === 'a' && host === 'first',
    )
  }
  expect(request).not.toHaveBeenCalled()
})

it.each(['desktop', 'web', 'web with browser preference changes'])(
  'requires a fresh host read before editing on %s',
  async (client) => {
    const part = hostSettingsPart(DEFAULT_SETTINGS)
    part.remoteDesktop!.shortcuts = { mac: [{ id: 'copy' }] }
    const primary = client === 'desktop' ? undefined : mockWeb(part)
    const request = primary?.request ?? mockShortcutHost(part.remoteDesktop!.shortcuts)
    mount({}, { hostPlatform: 'darwin', hostId: primary ? null : 'studio' })
    await editList()
    await click('Close')
    const read = Promise.withResolvers<RemoteDesktopShortcuts>()
    if (primary) primary.getShortcuts.mockReturnValue(read.promise)
    else request.mockReturnValueOnce(read.promise).mockResolvedValue(macFile('copy', 'save'))
    const menu = await shortcutMenu()
    const edit = menu.getByText('Edit shortcuts…')
    expect(edit.getAttribute('aria-disabled')).toBe('true')
    expect(menu.queryByText('Copy')).toBeNull()
    const fresh: RemoteDesktopShortcuts = { mac: [{ id: 'copy' }, { id: 'save' }] }
    if (primary && client !== 'web') {
      const { web, getShortcuts } = primary
      async function zoom(zoom: number) {
        const reads = getShortcuts.mock.calls.length
        await act(async () => {
          await web.update({ appearance: { zoom } })
        })
        expect(request).not.toHaveBeenCalled()
        expect(getShortcuts.mock.calls.length).toBeGreaterThan(reads)
      }
      await zoom(1.1)
      expect(edit.getAttribute('aria-disabled')).toBe('true')
      await act(async () => read.resolve(fresh))
      await click(edit)
      expect(button('Remove Save')).toBeTruthy()
      await zoom(1.2)
    } else {
      await act(async () => read.reject(new Error('Disconnected')))
      expect(edit.getAttribute('aria-disabled')).toBe('true')
      primary?.getShortcuts.mockResolvedValue(fresh)
      await click(menu.getByText(/Retry/))
      await click(edit)
    }
    await click('Undo')
    expect(writes(request)).toEqual([['copy', 'save', 'undo']])
  },
)

function macFile<T extends string>(...ids: T[]) {
  return { remoteDesktop: { shortcuts: { mac: ids.map((id) => ({ id })) } } }
}

async function editMac(...ids: string[]) {
  const request = mockShortcutHost(macFile(...ids).remoteDesktop.shortcuts)
  const viewer = mount({}, { hostPlatform: 'darwin' })
  await editList()
  return { request, viewer }
}

function writes(request: HostRequest) {
  return request.mock.calls
    .filter((args) => args.at(-2) === 'settings.update')
    .map((args) =>
      args.at(-1).patch.remoteDesktop.shortcuts.mac.map((item: { id: string }) => item.id),
    )
}

it('rechecks a standalone identity before reading an old computer on each menu opening', async () => {
  mountScreen()
  await settle()
  const identity = Promise.withResolvers<string | null>()
  standalone.shortcutAccount.mockReturnValueOnce(identity.promise)
  const read = vi.spyOn(Storage.prototype, 'getItem')
  await shortcutMenu()
  expect(read.mock.calls.some(([key]) => key.startsWith('rd.shortcuts.'))).toBe(false)
  expect(standalone.shortcuts).not.toHaveBeenCalled()
  await act(async () => identity.resolve('other'))
  await settle()
  expect(standalone.shortcuts).toHaveBeenCalledOnce()
  expect(read.mock.calls.some(([key]) => key.includes('owner'))).toBe(false)
})

it('uses the same account for a local list after moving the screen out and back', async () => {
  const request = mockShortcutHost()
  account('owner')
  const main = mount({}, { hostPlatform: 'darwin' })
  await editList()
  await click('Save')
  main.unmount()
  const own = mountScreen()
  await editList()
  expect(button('Remove Save')).toBeTruthy()
  await click('Remove Copy')
  standalone.shortcutAccount.mockResolvedValue('other')
  await focusScreen()
  expect(screen.queryByRole('dialog')).toBeNull()
  await editList()
  expect(button('Remove Copy')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Remove Save' })).toBeNull()
  own.unmount()
  mount({}, { hostPlatform: 'darwin' })
  const menu = await shortcutMenu()
  expect(menu.getByText('Save')).toBeTruthy()
  expect(menu.queryByText('Copy')).toBeNull()
  expect(request.mock.calls.every(([, method]) => method === 'settings.get')).toBe(true)
  expect(standalone.shortcuts.mock.calls.every(([items]) => items === undefined)).toBe(true)
})

it.each(['account', 'computer', 'platform'])(
  'hides the standalone list during account verification and rechecks %s after the pre-write read',
  async (change) => {
    standalone.shortcuts.mockResolvedValue({ mac: [{ id: 'copy' }] })
    standalone.shortcutAccount.mockResolvedValue('one')
    mountScreen()
    await editList()
    const owner = Promise.withResolvers<string>()
    standalone.shortcutAccount.mockReturnValueOnce(owner.promise)
    await focusScreen()
    expect(screen.queryByRole('button', { name: 'Remove Copy' })).toBeNull()
    await act(async () => owner.resolve('one'))
    await settle()
    const read = Promise.withResolvers<object>()
    standalone.shortcuts.mockReturnValueOnce(read.promise)
    await click('Remove Copy')
    if (change === 'account') standalone.shortcutAccount.mockResolvedValue('two')
    else
      standalone.target.mockResolvedValueOnce({
        hostId: change === 'computer' ? 'different' : 'studio',
        platform: change === 'platform' ? 'win32' : 'darwin',
      })
    await act(async () => read.resolve({ mac: [{ id: 'copy' }] }))
    await settle()
    expect(standalone.shortcuts.mock.calls.every(([items]) => items === undefined)).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  },
)

it.each(['success', 'failure'])(
  'waits for a closed viewer’s write before reading again on %s',
  async (outcome) => {
    const { request, viewer } = await editMac('copy')
    const finish = delayWrite(request, outcome, 'copy', 'save')
    await click('Save')
    viewer.unmount()
    patch({ phase: 'paused', attached: false })
    mount({}, { hostPlatform: 'darwin' })
    const menu = await shortcutMenu()
    const edit = menu.getByText('Edit shortcuts…')
    const before = [request.mock.calls.length, edit.getAttribute('aria-disabled')]
    request.mockResolvedValue(macFile('copy', 'save'))
    await finish()
    expect(before).toEqual([1, 'true'])
    expect(menu.getByText('Save')).toBeTruthy()
    await click(edit)
    expect(screen.queryByRole('alert')).toBeNull()
    request.mockResolvedValue(macFile('copy'))
    publishShortcuts(['copy'])
    await settle()
    await click('Undo')
    expect(writes(request)).toEqual([
      ['copy', 'save'],
      ['copy', 'undo'],
    ])
  },
)

it.each(['account', 'computer', 'disconnect'])(
  'cancels the standalone edit on %s change while a foreground refresh waits',
  async (change) => {
    standalone.shortcuts.mockResolvedValue(macFile('copy').remoteDesktop.shortcuts)
    mountScreen()
    await editList()
    const read = Promise.withResolvers<object>()
    standalone.shortcuts.mockReturnValueOnce(read.promise)
    await click('Undo')
    await focusScreen()
    if (change === 'disconnect') patch({ phase: 'reconnecting', viewerId: null })
    else if (change === 'account') standalone.shortcutAccount.mockResolvedValue('other')
    else standalone.target.mockResolvedValueOnce({ hostId: 'other', platform: 'darwin' })
    await act(async () => read.resolve(macFile('copy').remoteDesktop.shortcuts))
    await settle()
    expect(standalone.shortcuts.mock.calls.every(([items]) => items === undefined)).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  },
)

it('requires a fresh standalone read when both the write and the next read fail', async () => {
  standalone.shortcuts.mockResolvedValue({ mac: [{ id: 'copy' }] })
  mountScreen()
  await editList()
  standalone.shortcuts
    .mockResolvedValueOnce({ mac: [{ id: 'copy' }, { id: 'save' }] })
    .mockRejectedValueOnce(new Error('Write failed'))
    .mockRejectedValueOnce(new Error('Read failed'))
  await click('Undo')
  expect(standalone.shortcuts).toHaveBeenCalledWith(
    macFile('copy', 'save', 'undo').remoteDesktop.shortcuts.mac,
  )
  standalone.shortcuts.mockResolvedValueOnce(
    macFile('copy', 'save', 'search').remoteDesktop.shortcuts,
  )
  await retryShortcutRead()
  expect(standalone.shortcuts.mock.calls.filter(([items]) => items)).toHaveLength(1)
  expect(button('Remove Search')).toBeTruthy()
  expect(button('Remove Save')).toBeTruthy()
  expect(button('Remove Copy')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Remove Undo' })).toBeNull()
})

it.each(['read', 'write success', 'write failure'])(
  'R4 foreground while standalone %s is pending waits for the edit before refreshing',
  async (mode) => {
    const base = macFile('copy').remoteDesktop.shortcuts
    const saved = macFile('copy', 'undo').remoteDesktop.shortcuts
    const pending = Promise.withResolvers<RemoteDesktopShortcuts>()
    standalone.shortcuts.mockResolvedValue(base)
    mountScreen()
    await editList()
    standalone.shortcuts.mockClear()
    if (mode !== 'read') standalone.shortcuts.mockResolvedValueOnce(base)
    standalone.shortcuts.mockReturnValueOnce(pending.promise)
    if (mode === 'read') standalone.shortcuts.mockResolvedValueOnce(saved)
    await click('Undo')
    expect(button('Remove Copy').hasAttribute('disabled')).toBe(true)
    await focusScreen()
    const failed = mode === 'write failure'
    const current = failed ? macFile('copy', 'search') : macFile('copy', 'undo', 'search')
    standalone.shortcuts.mockResolvedValue(current.remoteDesktop.shortcuts)
    await act(async () => {
      if (failed) pending.reject(new Error('Rejected'))
      else pending.resolve(mode === 'read' ? base : saved)
    })
    await settle()
    expect(standalone.shortcuts.mock.calls).toEqual([[], [saved.mac], []])
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(button('Remove Search')).toBeTruthy()
    expect(!!screen.queryByRole('button', { name: 'Remove Undo' })).toBe(!failed)
    if (failed) expect(screen.getByRole('alert').textContent).toContain('Couldn’t save')
    else expect(screen.queryByRole('alert')).toBeNull()
  },
)

it('refreshes a standalone editor and applies the change to a fresh list before saving', async () => {
  let saved = [{ id: 'copy' }]
  standalone.shortcuts.mockImplementation(async (items?: { id: string }[]) => {
    if (items) saved = items
    return { mac: saved }
  })
  mountScreen()
  const menu = await shortcutMenu()
  expect(menu.getByText('Copy')).toBeTruthy()
  saved = [...saved, { id: 'save' }]
  await click(menu.getByText('Edit shortcuts…'))
  expect(button('Remove Save')).toBeTruthy()
  saved = [...saved, { id: 'paste' }]
  await focusScreen()
  expect(button('Remove Paste')).toBeTruthy()
  saved = [...saved, { id: 'screenshot' }]
  await click('Undo')
  expect(saved.map((item) => item.id)).toEqual(['copy', 'save', 'paste', 'screenshot', 'undo'])
  expect(button('Remove Screenshot')).toBeTruthy()
  saved = saved.filter((item) => item.id !== 'save')
  fireEvent.keyDown(button('Reorder Undo'), { key: 'ArrowUp', altKey: true })
  await settle()
  expect(saved.map((item) => item.id)).toEqual(['copy', 'paste', 'undo', 'screenshot'])
  saved = [{ id: 'selectAll' }, ...saved]
  await click('Remove Paste')
  expect(saved.map((item) => item.id)).toEqual(['selectAll', 'copy', 'undo', 'screenshot'])
  await click('Close')
  const reopened = await shortcutMenu()
  expect(reopened.getByText('Select all')).toBeTruthy()
  expect(reopened.queryByText('Paste')).toBeNull()
})

function publishShortcuts(ids: string[]) {
  const changed = vi.mocked(window.kettu.hosts.onSession).mock.lastCall![0]
  const event = { type: 'settings.changed', settings: macFile(...ids) }
  act(() => changed('studio', { kind: 'event', event } as never))
}

it('drops a failed move before the next edit even when the same row changes elsewhere', async () => {
  const { request } = await editMac('copy', 'save', 'undo')
  const finish = delayWrite(request, 'failure')
  request.mockResolvedValue(macFile('copy', 'undo', 'save', 'search'))
  fireEvent.keyDown(button('Reorder Save'), { key: 'ArrowUp', altKey: true })
  fireEvent.click(button('Paste'))
  await finish()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(!!screen.queryByRole('button', { name: 'Remove Search' })).toBe(true)
  request.mockResolvedValue(macFile('copy', 'undo', 'save'))
  publishShortcuts(['save', 'copy', 'undo'])
  await settle()
  await click('Paste')
  expect(writes(request)).toEqual([
    ['save', 'copy', 'undo'],
    ['copy', 'undo', 'save', 'paste'],
  ])
})

it('finishes a write after closing without reporting or retrying a late failure', async () => {
  const { request } = await editMac()
  const finish = delayWrite(request, 'failure')
  fireEvent.click(button('Create shortcut'))
  fireEvent.click(button('⌘'))
  fireEvent.click(button('⇥'))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Switch safely' } })
  fireEvent.click(button('Add'))
  await click('Close')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(Object.keys(localStorage).filter((key) => key.startsWith('rd.shortcuts.'))).toEqual([])
  await finish()
  expect(screen.queryByRole('alert')).toBeNull()
  await editList()
  expect(screen.queryByText('Switch safely')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(writes(request)).toHaveLength(1)
})

it.each(['disconnect', 'switch account', 'unpair', 'new connection'])(
  'closes the shortcut editor on %s',
  async (action) => {
    const { request } = await editMac('copy')
    const finish = delayWrite(request, 'success', 'copy', 'save')
    await click('Save')
    if (action === 'disconnect') patch({ phase: 'reconnecting', viewerId: null })
    else if (action === 'switch account') {
      request.mockRejectedValueOnce(new Error('Offline'))
      account('another')
    } else if (action === 'new connection') patch({ viewerId: 'next' })
    else act(() => useHostsStore.setState(({ status }) => ({ status: { ...status!, hosts: [] } })))
    await settle()
    const open = !!screen.queryByRole('dialog')
    await finish()
    expect(open).toBe(false)
    expect(writes(request)).toEqual([['copy', 'save']])
  },
)

const displays = [0, 1].map((index) => ({
  index,
  id: index,
  primary: index === 0,
  name: String(index),
  width: 640,
  height: 480,
  scaleFactor: 1,
}))

function typeOnScreen() {
  const input = document.querySelector('textarea')!
  input.focus()
  expect(document.activeElement).toBe(input)
  fireEvent.keyDown(input, { key: 'a', code: 'KeyA' })
  fireEvent.keyUp(input, { key: 'a', code: 'KeyA' })
}

it('releases the keyboard when the second display disappears with its menu open', async () => {
  const keyboard = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  mount({ displays })
  typeOnScreen()
  expect(keyboard).toHaveBeenCalledTimes(2)
  keyboard.mockClear()
  fireEvent.keyDown(button('Display'), { key: 'ArrowDown' })
  await settle()
  expect(screen.getByRole('menu')).toBeTruthy()
  patch({ displays: displays.slice(0, 1) })
  await settle()
  expect(screen.queryByRole('menu')).toBeNull()
  typeOnScreen()
  expect(keyboard.mock.calls.map(([, action]) => action)).toEqual(['down', 'up'])
  patch({ displays })
  expect(screen.queryByRole('menu')).toBeNull()
})

async function startCustom() {
  await click('Create shortcut')
  const record = button('Record shortcut')
  fireEvent.click(record)
  fireEvent.keyDown(record, { code: 'KeyK', key: 'K', shiftKey: true, metaKey: true })
  const field = screen.getByRole('textbox') as HTMLInputElement
  field.focus()
  fireEvent.change(field, { target: { value: 'Commit' } })
  function check(enabled: boolean) {
    expect(screen.queryByRole('textbox')).toBe(field)
    expect(field.value).toBe('Commit')
    expect(button('Record shortcut').textContent).toBe('⇧⌘K')
    for (const mod of ['⇧', '⌘']) expect(button(mod).getAttribute('aria-pressed')).toBe('true')
    expect(button('Add').hasAttribute('disabled')).toBe(!enabled)
  }
  check(true)
  return check
}

async function resumeCustom() {
  await click('Create shortcut')
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Commit')
  expect(button('Record shortcut').textContent).toBe('⇧⌘K')
  for (const mod of ['⇧', '⌘']) expect(button(mod).getAttribute('aria-pressed')).toBe('true')
  expect(button('Add').hasAttribute('disabled')).toBe(false)
}

it.each(['idle', 'reading', 'read failed'])(
  'keeps the custom shortcut after Back while %s',
  async (mode) => {
    const { request } = await editMac('copy')
    await startCustom()
    const gate = Promise.withResolvers<object>()
    if (mode !== 'idle') {
      request.mockReturnValueOnce(gate.promise)
      await focusScreen()
      if (mode === 'read failed') await act(async () => gate.reject(new Error('Offline')))
      expect(button('Add').hasAttribute('disabled')).toBe(true)
    }
    await click('Back')
    if (mode === 'reading') await act(async () => gate.resolve(macFile('copy')))
    if (mode === 'read failed') await click(button(/Retry/))
    await resumeCustom()
    expect(writes(request)).toEqual([])
  },
)

it('keeps the custom shortcut after Back to make room in a full list and adds it once', async () => {
  const rows = Array.from({ length: 22 }, (_, i) => ({
    id: 'u-' + String(i).padStart(8, '0'),
    key: { code: 'F' + (i + 1), modifiers: [] },
  }))
  const mac = [{ id: 'copy' }, ...rows]
  const request = mockShortcutHost({ mac })
  mount({}, { hostPlatform: 'darwin' })
  await editList()
  await startCustom()
  const full = [...mac, { id: 'search' }]
  request.mockResolvedValueOnce({ remoteDesktop: { shortcuts: { mac: full } } })
  publishShortcuts(full.map(({ id }) => id))
  await settle()
  expect(button('Add').hasAttribute('disabled')).toBe(true)
  await click('Back')
  expect(button('Create shortcut').hasAttribute('disabled')).toBe(true)
  request.mockImplementation(async (_host, _method, params) => params.patch)
  await click('Remove Copy')
  const kept = full.slice(1).map(({ id }) => id)
  expect(writes(request)).toEqual([kept])
  await resumeCustom()
  await click('Add')
  expect(writes(request)).toEqual([kept, [...kept, expect.stringMatching(/^u-/)]])
  expect(button('Remove Commit')).toBeTruthy()
  await click('Remove Search')
  await click('Create shortcut')
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('')
  expect(button('Add').hasAttribute('disabled')).toBe(true)
})

it('keeps the custom shortcut after a refused addition without resubmitting it', async () => {
  const { request } = await editMac('copy')
  await startCustom()
  request.mockRejectedValueOnce(new Error('Rejected'))
  await click('Add')
  expect(screen.getByRole('alert')).toBeTruthy()
  await resumeCustom()
  expect(writes(request)).toHaveLength(1)
})

it.each([
  'main focus',
  'web focus',
  'standalone focus',
  'main push',
  'web preference',
  'web push',
  'main control',
  'main focus retry',
])('R5 custom draft %s', async (mode) => {
  const web = mode.startsWith('web') ? await webShortcutViewer('copy') : undefined
  const separate = mode === 'standalone focus'
  const current = macFile('copy')
  const request =
    web?.request ??
    (separate
      ? standalone.shortcuts.mockResolvedValue(current.remoteDesktop.shortcuts)
      : mockShortcutHost(current.remoteDesktop.shortcuts))
  if (separate) mountScreen()
  else if (!web) mount({}, { hostPlatform: 'darwin' })
  await editList()
  const check = await startCustom()
  const gate = Promise.withResolvers<object>()
  request.mockClear().mockReturnValueOnce(gate.promise)
  if (mode === 'main push') publishShortcuts(['copy', 'search'])
  else if (mode === 'web push') act(() => web!.change('copy', 'search'))
  else if (mode === 'web preference')
    await act(async () => {
      await web!.settings.update({ appearance: { zoom: 1.1 } })
    })
  else if (mode !== 'main control') {
    fireEvent.blur(window)
    await focusScreen()
  }
  await settle()
  const idle = mode === 'main control'
  expect(request).toHaveBeenCalledTimes(idle ? 0 : 1)
  check(idle)
  if (!idle) fireEvent.click(button('Add'))
  if (mode.endsWith('retry')) {
    await act(async () => gate.reject(new Error('Read failed')))
    check(false)
    await click(button(/Retry/))
  } else {
    const result = mode.endsWith('push') ? macFile('copy', 'search') : current
    await act(async () => gate.resolve(separate ? result.remoteDesktop.shortcuts : result))
  }
  await settle()
  check(true)
  expect(separate ? request.mock.calls.filter(([items]) => items) : writes(request)).toEqual([])
  if (mode.endsWith('push')) {
    await click('Add')
    expect(writes(request)).toEqual([['copy', 'search', expect.stringMatching(/^u-/)]])
  }
})

it.each(['account', 'computer', 'disconnect', 'close'])(
  'clears a custom shortcut on %s during a refresh',
  async (change) => {
    const { request, viewer } = await editMac('copy')
    await startCustom()
    const gate = Promise.withResolvers<object>()
    request.mockReturnValueOnce(gate.promise)
    await focusScreen()
    if (change === 'account') account('other')
    else if (change === 'computer')
      viewer.rerender(
        <TooltipProvider>
          <RemoteDesktopViewer
            hostId="build"
            name="Build"
            hostPlatform="darwin"
            routeKind="relay"
          />
        </TooltipProvider>,
      )
    else if (change === 'disconnect') patch({ phase: 'reconnecting', viewerId: null })
    else await click('Close')
    await act(async () => gate.resolve(macFile('copy')))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(writes(request)).toHaveLength(0)
    if (change === 'close' || change === 'account') {
      await editList()
      await click('Create shortcut')
      expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('')
      expect(button('Add').hasAttribute('disabled')).toBe(true)
    }
  },
)

it.each([
  'read',
  'account',
  'read no focus',
  'account no focus',
  'read double failure',
  'unknown account',
])('R5 preflight %s', async (mode) => {
  const gate = Promise.withResolvers<undefined>()
  standalone.shortcuts.mockResolvedValue(macFile('copy').remoteDesktop.shortcuts)
  mountScreen()
  await editList()
  standalone.shortcuts.mockClear()
  const target = mode.startsWith('read') ? standalone.shortcuts : standalone.shortcutAccount
  target.mockReturnValueOnce(gate.promise)
  await click('Undo')
  expect(button('Remove Copy').hasAttribute('disabled')).toBe(true)
  if (!mode.endsWith('no focus')) await focusScreen()
  if (mode.endsWith('double failure'))
    standalone.shortcuts.mockRejectedValueOnce(new Error('Unavailable'))
  standalone.shortcuts.mockResolvedValue(macFile('copy', 'search').remoteDesktop.shortcuts)
  await act(async () => {
    if (mode === 'unknown account') gate.resolve(undefined)
    else gate.reject(new Error('Read failed'))
  })
  await settle()
  expect(standalone.shortcuts.mock.calls).toEqual([[], []])
  expect(screen.getByRole('dialog')).toBeTruthy()
  if (mode.endsWith('double failure')) await retryShortcutRead()
  else expect(screen.getByRole('alert').textContent).toContain('Couldn’t save. Try again.')
  expect(button('Remove Search')).toBeTruthy()
  expect(standalone.shortcuts.mock.calls.every(([items]) => items === undefined)).toBe(true)
})

it.each(['skip', 'focus', 'focus no failure'])(
  'R5 preflight custom in standalone %s',
  async (mode) => {
    const base = macFile('copy').remoteDesktop.shortcuts
    const gate = Promise.withResolvers<object>()
    standalone.shortcuts.mockResolvedValue(base)
    mountScreen()
    await editList()
    await startCustom()
    standalone.shortcuts.mockClear().mockReturnValueOnce(gate.promise)
    await click('Add')
    expect(standalone.shortcuts.mock.calls).toEqual([[]])
    if (mode !== 'skip') await focusScreen()
    const success = mode === 'focus no failure'
    await act(async () => {
      if (success) gate.resolve(base)
      else gate.reject(new Error('Read failed'))
    })
    await settle()
    expect(screen.getByRole('dialog')).toBeTruthy()
    const names = standalone.shortcuts.mock.calls.flatMap(([items]) =>
      items ? [items.at(-1).name] : [],
    )
    expect(names).toEqual(success ? ['Commit'] : [])
    expect(!!screen.queryByRole('alert')).toBe(!success)
    expect(button('Remove Copy')).toBeTruthy()
  },
)

it.each(['edit account', 'edit list', 'focus account', 'focus list', 'save account', 'save list'])(
  'keeps a retry in the standalone editor on a failed %s read',
  async (action) => {
    mountScreen()
    const menu = await shortcutMenu()
    const edit = menu.getByText('Edit shortcuts…')
    if (!action.startsWith('edit')) await click(edit)
    const source = action.endsWith('account') ? standalone.shortcutAccount : standalone.shortcuts
    source.mockRejectedValueOnce(new Error('Offline'))
    if (action.startsWith('save')) source.mockRejectedValueOnce(new Error('Still offline'))
    if (action.startsWith('focus')) await focusScreen()
    else await click(action.startsWith('edit') ? edit : 'Remove Copy')
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByText('Copy')).toBeNull()
    expect(standalone.shortcuts.mock.calls.every(([items]) => items === undefined)).toBe(true)
    await click(dialog.getByRole('button', { name: /Couldn’t load shortcuts.*Retry/ }))
    expect(button('Remove Copy')).toBeTruthy()
    await click('Close')
    const keyboard = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
    typeOnScreen()
    expect(keyboard.mock.calls.map(([, action]) => action)).toEqual(['down', 'up'])
    await focusScreen()
    expect(screen.queryByRole('dialog')).toBeNull()
  },
)

it('uses the toolbar icon size for the shortcut permission button', () => {
  vi.spyOn(systemKeys, 'useSystemKeys').mockReturnValue(true)
  mount({})
  renderViewerStyles()
  const access = button(/Allow Accessibility/)
  expect(Array.from(access.classList).sort()).toEqual(['k-rd-bar-icon', 'k-rd-bar-shortcuts'])
  expect(getComputedStyle(access).width).toBe('30px')
  expect(getComputedStyle(access).height).toBe('28px')
})

it('keeps the shortcut permission, quality and displays reachable from More with the keyboard', async () => {
  vi.spyOn(systemKeys, 'useSystemKeys').mockReturnValue(true)
  const select = vi.spyOn(sessions, 'selectRemoteDesktopDisplay').mockResolvedValue()
  const quality = vi.spyOn(sessions, 'changeRemoteDesktopQuality').mockResolvedValue()
  mount({ displays })
  expect(button(/Allow Accessibility/)).toBeTruthy()
  expect(button('Display')).toBeTruthy()
  expect(button('Quality')).toBeTruthy()
  const menu = within(await narrow())
  expect(document.querySelector('header')!.dataset.fold?.split(' ')).toContain('shortcuts')
  expect(menu.getByText(/Allow Accessibility/)).toBeTruthy()
  expect(menu.getByText('Read-only')).toBeTruthy()
  expect(menu.getByText('Capture shortcuts')).toBeTruthy()
  fireEvent.click(menu.getByText('Display 2'))
  expect(select).toHaveBeenCalledWith('studio', 1)
  await settle()
  fireEvent.keyDown(button('More'), { key: 'ArrowDown' })
  await settle()
  fireEvent.click(within(screen.getByRole('menu')).getByText('Native'))
  expect(quality).toHaveBeenCalledWith('studio', 'native')
})

const uncovered = { state: 'off', pending: null, removable: false } as const
const covered = { state: 'on', pending: null, removable: true } as const

it('adds no privacy control, fold step or warning when the feature is off', async () => {
  mount({ privacy: { ...uncovered, state: 'failed' } })
  const menu = await narrow()
  expect(screen.queryByRole('button', { name: 'Privacy screen' })).toBeNull()
  expect(menu.textContent).not.toContain('Privacy screen')
  expect(document.querySelector('header')!.dataset.fold).not.toContain('privacy')
  expect(screen.queryByText(/Couldn’t cover/)).toBeNull()
})

it('confirms covering once, respects a newer cover and reports failure', async () => {
  flags.privacy = true
  const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopPrivacy')
  mount({ privacy: uncovered })
  fireEvent.click(button('Privacy screen'))
  await settle()
  expect(document.activeElement).toBe(button('Cancel'))
  expect(toggle).not.toHaveBeenCalled()
  fireEvent.click(button('Cover screen'))
  expect(toggle).toHaveBeenCalledExactlyOnceWith('studio')
  patch({ privacy: { ...uncovered, pending: true } })
  expect(button('Privacy screen').hasAttribute('disabled')).toBe(true)
  patch({ privacy: { ...uncovered, state: 'failed' } })
  expect(screen.getByText(/Couldn’t cover Studio/)).toBeTruthy()
  fireEvent.click(button('Privacy screen'))
  await settle()
  patch({ privacy: covered })
  expect(screen.queryByText('Cover screen')).toBeNull()
  expect(button('Privacy screen').getAttribute('aria-pressed')).toBe('true')
  expect(toggle).toHaveBeenCalledTimes(1)
  fireEvent.click(button('Privacy screen'))
  expect(toggle).toHaveBeenCalledTimes(2)
})

it('explains a restricted privacy screen on focus without allowing it to be uncovered', async () => {
  flags.privacy = true
  const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopPrivacy')
  mount({ privacy: { ...covered, removable: false } })
  const control = button('Privacy screen')
  act(() => control.focus())
  await settle()
  expect(control.hasAttribute('data-popup-open')).toBe(true)
  const reason = screen.getByText('Only the device in control can uncover it')
  expect(reason.closest('[data-slot="tooltip-content"]')).toBeTruthy()
  expect(control.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(control)
  expect(toggle).not.toHaveBeenCalled()
})

it('explains a restricted cover inside More and allows retry there', async () => {
  flags.privacy = true
  mount({ privacy: { ...covered, removable: false } })
  const menu = within(await narrow())
  const item = menu.getByRole('menuitemcheckbox', { name: 'Privacy screen' })
  expect(item.getAttribute('aria-checked')).toBe('true')
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.textContent).toContain('Only the device in control')
  patch({ privacy: uncovered })
  fireEvent.click(item)
  await settle()
  expect(document.activeElement).toBe(button('Cancel'))
  expect(button('Cover screen')).toBeTruthy()
})

function paintedViewer() {
  const thumbnail = vi.fn()
  const jpeg = 'data:image/jpeg;base64,AA=='
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never)
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(jpeg)
  const { container, unmount } = mount({}, { onThumbnail: thumbnail })
  const sink = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![2]
  const paint = () =>
    act(() => {
      expect(sink.drawFrame({} as ImageBitmap, 640, 480)).toBe(true)
    })
  paint()
  expect(thumbnail).toHaveBeenCalledExactlyOnceWith(jpeg)
  return { thumbnail, jpeg, encode, container, unmount, sink, paint }
}

it.each(['closed', 'error'] as const)(
  'starts a fresh first frame after %s on the same page',
  (phase) => {
    const reconnect = vi.spyOn(sessions, 'reconnectRemoteDesktopSession').mockReturnValue(undefined)
    const disconnect = vi
      .spyOn(sessions, 'disconnectRemoteDesktopSession')
      .mockReturnValue(undefined)
    const { thumbnail, jpeg, encode, container, sink, paint } = paintedViewer()
    if (phase === 'closed') {
      fireEvent.click(button('Disconnect'))
      expect(disconnect).toHaveBeenCalledWith('studio', 'user', jpeg)
    }
    patch({ phase, viewerId: null, lastFrameDataUrl: jpeg })
    expect(sink.captureThumbnail?.()).toBeNull()
    thumbnail.mockClear()
    fireEvent.click(button('Reconnect'))
    expect(reconnect).toHaveBeenCalledWith('studio', 'Studio')
    patch({ phase: 'connecting', hasFirstFrame: false })
    expect(container.querySelector('.k-rd-poster')?.getAttribute('src')).toBe(jpeg)
    expect(container.querySelector('.k-rd-wait')).toBeTruthy()
    fireEvent(window, new Event('beforeunload'))
    expect(thumbnail).not.toHaveBeenCalled()
    patch({ phase: 'live', viewerId: 'next' })
    const next = 'data:image/jpeg;base64,AQ=='
    encode.mockReturnValue(next)
    paint()
    paint()
    expect(thumbnail).toHaveBeenCalledExactlyOnceWith(next)
    expect(container.querySelector('.k-rd-poster')).toBeNull()
  },
)

it('does not save a stale canvas when leaving before the new picture arrives', () => {
  const { jpeg, thumbnail, unmount, sink } = paintedViewer()
  patch({ phase: 'closed', lastFrameDataUrl: jpeg })
  patch({ phase: 'connecting', hasFirstFrame: false })
  unmount()
  expect(sessions.detachRemoteDesktopViewer).toHaveBeenCalledWith('studio', null, sink)
  expect(thumbnail).toHaveBeenCalledTimes(1)
})

it('retains the painted frame and thumbnail across automatic reconnection', () => {
  const { jpeg, thumbnail, sink, paint } = paintedViewer()
  patch({ phase: 'reconnecting', heldFrame: true, hasFirstFrame: false })
  expect(sink.captureThumbnail?.()).toBe(jpeg)
  patch({ phase: 'live', heldFrame: false, hasFirstFrame: true })
  paint()
  expect(thumbnail).toHaveBeenCalledTimes(1)
})

it('disconnects and reconnects in a standalone window without handing the screen back', () => {
  const disconnect = vi.spyOn(sessions, 'disconnectRemoteDesktopSession').mockReturnValue(undefined)
  const reconnect = vi.spyOn(sessions, 'reconnectRemoteDesktopSession').mockReturnValue(undefined)
  store.setState({ byKey: { [key]: createEmptySnapshot(key, 'studio', 'Studio', 'jpeg') } })
  renderScreen()
  patch({ phase: 'connecting' })
  patch({ phase: 'live', viewerId: 'first', hasFirstFrame: true })
  expect(standalone.taken).toHaveBeenCalledOnce()
  fireEvent.click(button('Stream diagnostics'))
  expect(screen.queryByRole('button', { name: 'Dedicated route' })).toBeNull()
  fireEvent.click(button('Stream diagnostics'))
  fireEvent.click(button('Disconnect'))
  expect(disconnect).toHaveBeenCalledExactlyOnceWith('studio', 'user', null)
  patch({ phase: 'closed', viewerId: null, hasFirstFrame: false })
  fireEvent.click(button('Reconnect'))
  expect(reconnect).toHaveBeenCalledExactlyOnceWith('studio', 'Studio')
  patch({ phase: 'live', viewerId: 'second', hasFirstFrame: true })
  expect(standalone.taken).toHaveBeenCalledOnce()
  expect(standalone.failed).not.toHaveBeenCalled()
  expect(standalone.giveBack).not.toHaveBeenCalled()
})

it('carries a read-only choice across windows without taking control from another device', () => {
  renderScreen({ mode: 'view', watchOnly: 'user', replaces: 'previous' })
  const options = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![3]
  expect(options).toMatchObject({ initialMode: 'view', watchOnly: 'user', replaces: 'previous' })
  expect(options).not.toHaveProperty('takeOver', true)
  patch({ phase: 'live', mode: 'view', viewerId: 'v', watchOnly: 'user' })
  expect(standalone.taken).toHaveBeenLastCalledWith('user')
})

it('hands the first painted picture and the last thumbnail back to the standalone window', () => {
  const thumbnail = vi.fn()
  const drawImage = vi.fn()
  const jpeg = 'data:image/jpeg;base64,AA=='
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValueOnce(null)
    .mockReturnValue({ drawImage } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(jpeg)
  const { container, unmount } = mount(
    { lastFrameDataUrl: jpeg },
    { hideRouteTools: true, onThumbnail: thumbnail },
  )
  const sink = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![2]
  // yuyu: Disconnect leaves the standalone window open for another connection.
  expect(button('Disconnect').hasAttribute('disabled')).toBe(false)
  expect(sink.canvas).toBe(container.querySelector('canvas'))
  expect(sink.drawFrame({} as ImageBitmap, 640, 480)).toBe(false)
  expect(thumbnail).not.toHaveBeenCalled()
  expect(container.querySelector('.k-rd-poster')).toBeTruthy()
  act(() => {
    expect(sink.drawFrame({} as ImageBitmap, 640, 480)).toBe(true)
  })
  expect(thumbnail).toHaveBeenCalledExactlyOnceWith(jpeg)
  expect(container.querySelector('.k-rd-poster')).toBeNull()
  fireEvent(window, new Event('beforeunload'))
  expect(thumbnail).toHaveBeenCalledTimes(2)
  unmount()
  expect(sessions.detachRemoteDesktopViewer).toHaveBeenCalledWith('studio', jpeg, sink)
})

it('keeps the agent warning and requires the takeover banner when another device controls', async () => {
  const takeover = vi.spyOn(sessions, 'takeOverRemoteDesktopSession').mockResolvedValue()
  const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopReadOnly').mockResolvedValue()
  const { container } = mount({
    mode: 'view',
    activeController: { viewerId: 'b', deviceId: 'phone', deviceName: 'Phone', via: 'direct' },
    agentOperator: { sessionId: 'a', agentName: 'Agent' },
  })
  expect(screen.getByText(/Phone is currently controlling/)).toBeTruthy()
  expect(screen.getByText(/Agent is using Computer Use/)).toBeTruthy()
  expect(button(/Read-only: watch/).hasAttribute('disabled')).toBe(true)
  fireEvent.click(container.querySelector('canvas')!)
  expect(container.querySelector('.k-rd-tag button')).toBeNull()
  expect(toggle).not.toHaveBeenCalled()
  expect(takeover).not.toHaveBeenCalled()
  fireEvent.click(button('Take over'))
  await settle()
  expect(takeover).toHaveBeenCalledExactlyOnceWith('studio')
})

it('copies blocked text on demand and shows only the watched cursor in read-only mode', () => {
  const copy = vi.spyOn(sessions, 'copyRemoteDesktopText')
  const { container } = mount({
    clipboardNotice: { kind: 'blocked', text: 'shared word' },
    cursorIncluded: false,
    cursor: {
      visible: true,
      x: 0.5,
      y: 0.5,
      shape: 'pointingHand',
      transform: 'translate(50%, 50%)',
    },
  })
  expect(container.querySelector('.k-rd-cursor')).toBeNull()
  fireEvent.click(button('Copy'))
  expect(copy).toHaveBeenCalledExactlyOnceWith('studio', 'shared word')
  patch({ mode: 'view' })
  expect(screen.getByText('Read-only')).toBeTruthy()
  expect(container.querySelector<HTMLElement>('.k-rd-cursor')?.style.transform).toBe(
    'translate(50%, 50%)',
  )
  expect(container.querySelector('canvas')?.hasAttribute('data-remote-control')).toBe(false)
})

function watchAt(ratio: number, hostPlatform?: RemoteDesktopViewerProps['hostPlatform']) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000 * ratio)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1000 * ratio)
  const display = {
    id: 7,
    index: 3,
    name: 'Retina',
    width: 2000,
    height: 1200,
    scaleFactor: 2,
    primary: true,
  }
  return mount(
    {
      mode: 'view',
      cursorIncluded: false,
      displays: [{ ...display, index: 0, width: 4000 }, display],
      activeDisplayIndex: 3,
      resolution: { width: 800, height: 480 },
    },
    { hostPlatform },
  )
}

it.each([
  [0.4, 5 / 6],
  [0.7, 5 / 6],
  [0.9, 0.9],
  [1, 1],
  [1.5, 1.5],
  [2, 1.5],
])('scales all watched shapes and pictures at %sx around the actual hotspot', (ratio, scale) => {
  const { container } = watchAt(ratio!)
  const pointer = new DesktopCursor()
  const state = { x: 0.25, y: 0.75, visible: true }
  const check = (x: number, y: number) => {
    patch({ cursor: pointer.watched()! })
    const overlay = container.querySelector<HTMLElement>('.k-rd-cursor')!
    const glyph = overlay.firstElementChild as HTMLElement
    expect(overlay.style.transform).toBe(`translate(25%, 75%) translate(-${x}px, -${y}px)`)
    expect(glyph.style.transformOrigin).toBe(`${x}px ${y}px`)
    expect(glyph.style.transform).toBe(`scale(${scale})`)
    return glyph
  }
  for (const [shape, x, y] of [
    ['arrow', 0.5, 0.5],
    ['pointingHand', 8, 2],
    ['ibeam', 7, 10],
    ['crosshair', 9, 9],
    ['resizeHorizontal', 10, 7],
    ['resizeVertical', 7, 10],
  ] as const) {
    pointer.receive({ ...state, shape }, true)
    const glyph = check(x, y)
    expect(glyph.getAttribute('fill')).toBe('var(--canvas-ink)')
    expect(glyph.getAttribute('stroke')).toBe('var(--canvas)')
    if (shape === 'arrow') {
      expect(glyph.getAttribute('width')).toBe('12')
      expect(glyph.getAttribute('height')).toBe('18')
    }
  }
  const image = '1234567890abcdef'
  pointer.add(
    {
      type: 'cursor.image',
      id: image,
      width: 4,
      height: 4,
      hotX: 1,
      hotY: 2,
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADUlEQVR4nGNgGAUgAAABCAABgukLHQAAAABJRU5ErkJggg==',
    },
    true,
  )
  pointer.receive({ ...state, shape: 'arrow', image }, true)
  const picture = check(1, 2)
  expect(picture.tagName).toBe('IMG')
  expect(picture.getAttribute('width')).toBe('4')
  patch({ cursorIncluded: true })
  expect(container.querySelector('.k-rd-cursor')).toBeNull()
  patch({ cursorIncluded: false, mode: 'control' })
  expect(container.querySelector('.k-rd-cursor')).toBeNull()
})

it.each(['win32', 'darwin', 'linux'] as const)(
  'uses the %s host palette in either theme',
  (platform) => {
    const { container } = watchAt(1, platform)
    patch({ cursor: { x: 0.25, y: 0.5, visible: true, shape: 'arrow' } })
    for (const theme of ['dark', 'light']) {
      container.dataset.theme = theme
      const svg = container.querySelector('.k-rd-cursor svg')!
      expect(svg.getAttribute('fill')).toBe(
        platform === 'win32' ? 'var(--canvas)' : 'var(--canvas-ink)',
      )
      expect(svg.getAttribute('stroke')).toBe(
        platform === 'win32' ? 'var(--canvas-ink)' : 'var(--canvas)',
      )
    }
  },
)

it('hides only an idle local pointer and restores it on motion, exit, menus or control', () => {
  vi.useFakeTimers()
  try {
    renderViewerStyles()
    const { container } = mount({ mode: 'view' })
    const canvas = container.querySelector('canvas')!
    const cursor = () => getComputedStyle(canvas).cursor
    fireEvent.pointerMove(canvas)
    act(() => vi.advanceTimersByTime(1999))
    expect(cursor()).not.toBe('none')
    act(() => vi.advanceTimersByTime(1))
    expect(cursor()).toBe('none')
    fireEvent.pointerMove(canvas)
    expect(cursor()).not.toBe('none')
    act(() => vi.advanceTimersByTime(2000))
    fireEvent.pointerLeave(canvas)
    expect(cursor()).not.toBe('none')
    fireEvent.pointerMove(canvas)
    act(() => vi.advanceTimersByTime(2000))
    fireEvent.click(button('Stream diagnostics'))
    expect(cursor()).not.toBe('none')
    fireEvent.pointerMove(canvas)
    act(() => vi.advanceTimersByTime(2500))
    expect(cursor()).not.toBe('none')
    fireEvent.click(button('Stream diagnostics'))
    fireEvent.pointerMove(canvas)
    act(() => vi.advanceTimersByTime(2000))
    expect(cursor()).toBe('none')
    patch({ mode: 'control' })
    expect(cursor()).not.toBe('none')
  } finally {
    vi.useRealTimers()
  }
})

it.each(['wheel', 'key', 'click'])(
  'offers control once on %s, then only on another click',
  async (action) => {
    const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopReadOnly').mockResolvedValue()
    const { container } = mount({ mode: 'view' })
    const canvas = container.querySelector('canvas')!
    const key = () =>
      fireEvent.keyDown(container.querySelector('.k-rd-stage')!, { key: 'a', code: 'KeyA' })
    const hint = () => container.querySelector<HTMLButtonElement>('.k-rd-tag .k-rd-btn')
    vi.useFakeTimers()
    try {
      if (action === 'wheel') fireEvent.wheel(canvas, { deltaY: 2 })
      if (action === 'key') key()
      if (action === 'click') fireEvent.click(canvas)
      expect(hint()?.textContent).toBe('Request control')
      expect(toggle).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(6000))
      patch({ phase: 'reconnecting', hasFirstFrame: false })
      patch({ phase: 'live', hasFirstFrame: true })
      key()
      fireEvent.wheel(canvas, { deltaY: 2 })
      expect(hint()).toBeNull()
      fireEvent.click(canvas)
      await act(async () => {
        fireEvent.click(hint()!)
      })
      expect(toggle).toHaveBeenCalledExactlyOnceWith('studio')
      patch({ mode: 'control' })
      expect(hint()).toBeNull()
      patch({ mode: 'view' })
      key()
      expect(hint()).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  },
)

function fullscreenViewer(theme = 'light', props: Partial<RemoteDesktopViewerProps> = {}) {
  const { container } = mount({}, props)
  const page = container.querySelector('.k-rd-page')!
  container.dataset.theme = theme
  const original = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')
  Object.defineProperty(document, 'fullscreenElement', { value: page, configurable: true })
  vi.useFakeTimers()
  return {
    header: container.querySelector('header')!,
    restore() {
      vi.useRealTimers()
      if (original) Object.defineProperty(document, 'fullscreenElement', original)
      else Reflect.deleteProperty(document, 'fullscreenElement')
    },
  }
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

// happy-dom has no input modality. Model the browser's focus-visible decision per control.
function pointerFocus(control: HTMLElement) {
  const matches = control.matches.bind(control)
  vi.spyOn(control, 'matches').mockImplementation((selector) =>
    selector === ':focus-visible' ? false : matches(selector),
  )
}

it.each(['dark', 'light'])('keeps the %s full-screen toolbar accessible while focused', (theme) => {
  const { header, restore } = fullscreenViewer(theme)
  try {
    fireEvent(document, new Event('fullscreenchange'))
    advance(2100)
    expect(header.hasAttribute('data-hidden')).toBe(true)
    const handle = button('Show Remote Desktop toolbar')
    const diagnostics = button('Stream diagnostics')
    act(() => handle.focus())
    expect(header.hasAttribute('data-hidden')).toBe(false)
    fireEvent.click(handle, { detail: 0 })
    expect(document.activeElement).toBe(diagnostics)
    fireEvent.pointerOut(header)
    advance(600)
    expect(header.hasAttribute('data-hidden')).toBe(false)
    for (const control of header.querySelectorAll('button')) {
      expect(control.getAttribute('aria-label') || control.textContent?.trim()).toBeTruthy()
    }
    act(() => diagnostics.blur())
    expect(header.hasAttribute('data-hidden')).toBe(true)
  } finally {
    restore()
  }
})

it('hides the toolbar 500 ms after a pointer leaves a clicked control', async () => {
  const { header, restore } = fullscreenViewer()
  try {
    fireEvent(document, new Event('fullscreenchange'))
    const control = button(/Read-only: watch/)
    pointerFocus(control)
    fireEvent.pointerOver(control)
    fireEvent.pointerDown(control)
    act(() => control.focus())
    await act(async () => {
      fireEvent.click(control, { detail: 1 })
    })
    fireEvent.pointerOut(control)
    advance(499)
    expect(header.hasAttribute('data-hidden')).toBe(false)
    advance(1)
    expect(header.hasAttribute('data-hidden')).toBe(true)
  } finally {
    restore()
  }
})

it('lets a pointer open the handle without moving focus into the toolbar', () => {
  const { header, restore } = fullscreenViewer()
  try {
    fireEvent(document, new Event('fullscreenchange'))
    advance(2100)
    const handle = button('Show Remote Desktop toolbar')
    pointerFocus(handle)
    fireEvent.pointerDown(handle)
    act(() => handle.focus())
    fireEvent.click(handle, { detail: 1 })
    advance(0)
    expect(document.activeElement).toBe(handle)
    expect(header.hasAttribute('data-hidden')).toBe(false)
    fireEvent.pointerOut(handle)
    advance(500)
    expect(header.hasAttribute('data-hidden')).toBe(true)
  } finally {
    restore()
  }
})

it.each(['Stream diagnostics', 'Quality'])('keeps the toolbar visible while %s is open', (name) => {
  const { header, restore } = fullscreenViewer()
  try {
    fireEvent(document, new Event('fullscreenchange'))
    const control = button(name)
    if (name === 'Quality') fireEvent.keyDown(control, { key: 'ArrowDown' })
    else fireEvent.click(control, { detail: 1 })
    fireEvent.pointerOut(header)
    advance(2100)
    expect(control.getAttribute('aria-expanded')).toBe('true')
    expect(header.hasAttribute('data-hidden')).toBe(false)
  } finally {
    restore()
  }
})

it('keeps keyboard focus on the toolbar when entering full screen without a pointer', () => {
  const original = Object.getOwnPropertyDescriptor(document, 'fullscreenEnabled')
  Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true })
  try {
    const { container } = mount()
    const request = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(container.querySelector('.k-rd-page'), 'requestFullscreen', {
      value: request,
    })
    const enter = button('Full screen')
    act(() => enter.focus())
    fireEvent.click(enter, { detail: 0 })
    expect(request).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(enter)
  } finally {
    if (original) Object.defineProperty(document, 'fullscreenEnabled', original)
    else Reflect.deleteProperty(document, 'fullscreenEnabled')
  }
})

it('lets the viewer decline the privacy cover without sending a command', async () => {
  flags.privacy = true
  const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopPrivacy')
  mount({ privacy: uncovered })
  fireEvent.click(button('Privacy screen'))
  await settle()
  fireEvent.click(button('Cancel'))
  await settle()
  expect(screen.queryByText('Cover screen')).toBeNull()
  expect(toggle).not.toHaveBeenCalled()
})

it.each([
  ['Move out', 'once'],
  ['Move back', 'once'],
  ['Move out', 'closed'],
  ['Move back', 'unmounted'],
  ['Move out', 'replaced'],
] as const)('leaves full screen before %s (%s)', async (label, action) => {
  const run = vi.fn()
  const move = { icon: PictureInPictureExitIcon, label, run }
  const { restore } = fullscreenViewer('light', { move })
  const original = Object.getOwnPropertyDescriptor(document, 'exitFullscreen')
  const gate = Promise.withResolvers<void>()
  const exit = vi.fn(async () => {
    await gate.promise
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    fireEvent(document, new Event('fullscreenchange'))
  })
  Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true })
  try {
    fireEvent(document, new Event('fullscreenchange'))
    fireEvent.click(button(label))
    if (action === 'once') fireEvent.click(button(label))
    if (action === 'closed') patch({ phase: 'closed', viewerId: null })
    if (action === 'replaced') patch({ viewerId: 'new' })
    if (action === 'unmounted') cleanup()
    expect(run).not.toHaveBeenCalled()
    await act(async () => {
      gate.resolve()
    })
    expect(exit).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledTimes(action === 'once' ? 1 : 0)
  } finally {
    gate.resolve()
    if (original) Object.defineProperty(document, 'exitFullscreen', original)
    else Reflect.deleteProperty(document, 'exitFullscreen')
    restore()
  }
})

it('lets the full-screen toolbar choose shortcut capture for after exit', async () => {
  const send = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  const { header, restore } = fullscreenViewer()
  try {
    fireEvent(document, new Event('fullscreenchange'))
    const control = header.querySelector('.k-rd-bar-shortcuts')!
    const stage = document.querySelector('.k-rd-stage')!
    const tab = () => {
      fireEvent.keyDown(stage, { key: 'Tab', code: 'Tab' })
      return send.mock.lastCall?.[3]?.captureShortcuts
    }
    expect(control.getAttribute('aria-pressed')).toBe('false')
    expect(tab()).toBe(true)
    vi.useRealTimers()
    const menu = await shortcutMenu()
    expect(header.closest('.k-rd-page')!.contains(screen.getByRole('menu'))).toBe(true)
    send.mockClear()
    tab()
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(menu.getByRole('menuitemcheckbox'))
    await settle()
    expect(control.getAttribute('aria-pressed')).toBe('true')
    expect(stage.contains(document.activeElement)).toBe(true)
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    fireEvent(document, new Event('fullscreenchange'))
    expect(tab()).toBe(true)
    fireEvent.click((await shortcutMenu()).getByRole('menuitemcheckbox'))
    await settle()
    expect(tab()).toBe(false)
  } finally {
    restore()
  }
})

it('does not move a busy screen again in full screen', () => {
  const run = vi.fn()
  const move = { icon: PictureInPictureExitIcon, label: 'Moving', busy: true, run }
  const { restore } = fullscreenViewer('light', { move })
  try {
    fireEvent(document, new Event('fullscreenchange'))
    const moving = button('Moving')
    expect(moving.hasAttribute('disabled')).toBe(true)
    fireEvent.click(moving)
    expect(run).not.toHaveBeenCalled()
  } finally {
    restore()
  }
})

it('can opt out of shortcut capture on exit through the folded full-screen toolbar', async () => {
  const send = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  const { restore } = fullscreenViewer()
  vi.useRealTimers()
  try {
    fireEvent.click((await shortcutMenu()).getByRole('menuitemcheckbox'))
    await settle()
    fireEvent(document, new Event('fullscreenchange'))
    const menu = within(await narrow())
    fireEvent.keyDown(menu.getByText(/Capture shortcuts/).closest('[role=menuitem]')!, {
      key: 'ArrowRight',
    })
    await settle()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Capture shortcuts' }))
    await settle()
    const stage = document.querySelector('.k-rd-stage')!
    expect(stage.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(stage, { key: 'Tab', code: 'Tab' })
    expect(send.mock.lastCall?.[3]?.captureShortcuts).toBe(true)
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    fireEvent(document, new Event('fullscreenchange'))
    fireEvent.keyDown(stage, { key: 'Tab', code: 'Tab' })
    expect(send.mock.lastCall?.[3]?.captureShortcuts).toBe(false)
  } finally {
    restore()
  }
})

it('hides the stationary pointer again after focus returns over the picture', () => {
  vi.useFakeTimers()
  try {
    renderViewerStyles()
    const { container } = mount({ mode: 'view' })
    const canvas = container.querySelector('canvas')!
    const matches = canvas.matches.bind(canvas)
    vi.spyOn(canvas, 'matches').mockImplementation(
      (selector) => selector === ':hover' || matches(selector),
    )
    fireEvent.pointerMove(canvas)
    act(() => vi.advanceTimersByTime(2000))
    expect(getComputedStyle(canvas).cursor).toBe('none')
    fireEvent.blur(window)
    expect(getComputedStyle(canvas).cursor).not.toBe('none')
    fireEvent.focus(window)
    act(() => vi.advanceTimersByTime(2000))
    expect(getComputedStyle(canvas).cursor).toBe('none')
  } finally {
    vi.useRealTimers()
  }
})
