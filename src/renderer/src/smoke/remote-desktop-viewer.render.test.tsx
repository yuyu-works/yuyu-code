import { readFileSync } from 'node:fs'
import { PictureInPictureExitIcon } from '@hugeicons/core-free-icons'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hostSettingsPart } from '@shared/remote/host-admin'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { WebSettings } from '@renderer/web/settings'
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
function mockShortcutHost(shortcuts?: object) {
  const request = vi.fn().mockResolvedValue({ remoteDesktop: { shortcuts } })
  const onSession = vi.fn(() => () => {})
  Object.defineProperty(window, 'kettu', {
    value: Object.assign(Object.create(api), { hosts: { request, onSession } }),
    configurable: true,
  })
  return request
}

const store = sessions.useRemoteDesktopSessionsStore
const initial = store.getState()
const key = sessions.remoteDesktopSessionKey('studio')
type Snapshot = sessions.RemoteDesktopSessionSnapshot
const button = (name: string | RegExp) => screen.getByRole('button', { name })

beforeEach(() => {
  standalone.taken.mockClear()
  flags.privacy = false
  applyLanguage('en')
  seedStores()
  vi.spyOn(sessions, 'attachRemoteDesktopViewer').mockReturnValue(undefined)
  vi.spyOn(sessions, 'detachRemoteDesktopViewer').mockReturnValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'kettu', { value: api, configurable: true })
  store.setState(initial, true)
  applyLanguage('en')
})

function mount(update: Partial<Snapshot> = {}, props: Partial<RemoteDesktopViewerProps> = {}) {
  const snapshot: Snapshot = {
    ...createEmptySnapshot(key, 'studio', 'Studio', 'jpeg'),
    phase: 'live',
    attached: true,
    hasFirstFrame: true,
    viewerId: 'viewer',
    mode: 'control',
    routeKind: 'p2p',
    ...update,
  }
  store.setState({ byKey: { [key]: snapshot } })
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
  const menu = await shortcutMenu()
  expect(request).toHaveBeenCalledWith('studio', 'settings.get', undefined)
  expect(menu.getByText('Send to Studio')).toBeTruthy()
  expect(menu.getByText('⌘⇥')).toBeTruthy()
  expect(menu.getAllByRole('menuitem')).toHaveLength(6)
  const stage = document.querySelector('.k-rd-stage')!
  fireEvent.keyDown(stage, { key: 'a', code: 'KeyA' })
  fireEvent.keyUp(stage, { key: 'a', code: 'KeyA' })
  expect(keyboard).not.toHaveBeenCalled()
  fireEvent.click(menu.getByText('Switch app'))
  await settle()
  expect(send).toHaveBeenCalledWith('studio', { code: 'Tab', modifiers: ['meta'] })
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
  standalone.shortcuts.mockResolvedValue({ mac: [{ id: 'save' }] })
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  const keyboard = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  render(
    <TooltipProvider>
      <ScreenRoot
        target={{
          hostId: 'studio',
          hostName: 'Studio',
          platform: 'darwin',
          mode: 'control',
          quality: 'auto',
          routeKind: 'direct',
        }}
      />
    </TooltipProvider>,
  )
  patch({
    ...createEmptySnapshot(key, 'studio', 'Studio', 'jpeg'),
    phase: 'live',
    mode: 'control',
    hasFirstFrame: true,
    viewerId: 'v',
  })
  const menu = await shortcutMenu()
  expect(menu.getByText('⌘S')).toBeTruthy()
  fireEvent.click(menu.getByText('Edit shortcuts…'))
  await settle()
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.click(button('Remove Save'))
  await settle()
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([])
  fireEvent.click(button('Copy'))
  await settle()
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([{ id: 'copy' }])
  fireEvent.click(button('Create shortcut'))
  fireEvent.click(button('⌘'))
  fireEvent.click(button('⇥'))
  fireEvent.click(button('Try it'))
  expect(send).toHaveBeenCalledWith('studio', { code: 'Tab', modifiers: ['meta'] })
  const record = button('Record shortcut')
  fireEvent.click(record)
  fireEvent.keyDown(record, { code: 'KeyK', key: 'K', shiftKey: true, metaKey: true })
  expect(keyboard).not.toHaveBeenCalled()
  expect(dialog.getByText('⇧⌘K')).toBeTruthy()
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Commit' } })
  fireEvent.click(button('Add'))
  await settle()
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

it('sends intercepted keys and reorders the primary web host list through WebSettings', async () => {
  const web = new WebSettings(null)
  const part = hostSettingsPart(DEFAULT_SETTINGS)
  part.remoteDesktop!.shortcuts = { windows: [{ id: 'switchApp' }, { id: 'copy' }] }
  const request = vi.fn().mockResolvedValue(part)
  web.attach({ request, onState: () => () => {}, onAdminEvent: () => () => {} })
  web.takeHost(part)
  Object.defineProperty(window, 'kettu', {
    value: Object.assign(Object.create(api), {
      client: 'web',
      settings: web,
      remoteDesktop: { getShortcuts: async () => (await web.get()).remoteDesktop.shortcuts },
    }),
    configurable: true,
  })
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  const self = sessions.remoteDesktopSessionKey(null)
  store.setState({
    byKey: {
      [self]: {
        ...createEmptySnapshot(self, null, 'Studio', 'jpeg'),
        phase: 'live',
        attached: true,
        hasFirstFrame: true,
        viewerId: 'web',
        mode: 'control',
      },
    },
  })
  render(
    <TooltipProvider>
      <RemoteDesktopViewer hostId={null} name="Studio" hostPlatform="win32" routeKind="direct" />
    </TooltipProvider>,
  )
  const menu = await shortcutMenu()
  expect(menu.getByText('Alt+Tab')).toBeTruthy()
  fireEvent.click(menu.getByText('Switch app'))
  await settle()
  expect(send).toHaveBeenCalledWith(null, { code: 'Tab', modifiers: ['alt'] })
  fireEvent.click((await shortcutMenu()).getByText('Edit shortcuts…'))
  await settle()
  fireEvent.keyDown(button('Reorder Copy'), { key: 'ArrowUp', altKey: true })
  await settle()
  expect(request).toHaveBeenCalledWith('settings.update', {
    patch: { remoteDesktop: { shortcuts: { windows: [{ id: 'copy' }, { id: 'switchApp' }] } } },
  })
  const newer = structuredClone(part)
  newer.remoteDesktop!.shortcuts = { windows: [{ id: 'search' }] }
  act(() => web.takeHost(newer))
  expect(button('Remove Search')).toBeTruthy()
})

it('keeps edits for an older computer on this device and lets a new host list replace them', async () => {
  const request = mockShortcutHost()
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  const legacy = mount({}, { hostPlatform: 'darwin' })
  try {
    const menu = await shortcutMenu()
    fireEvent.click(menu.getByText('Edit shortcuts…'))
    await settle()
    fireEvent.click(button('Remove Copy'))
    fireEvent.click(button('Save'))
    await settle()
    expect(request.mock.calls.every(([, method]) => method === 'settings.get')).toBe(true)
    legacy.unmount()
    mount({}, { hostPlatform: 'darwin' })
    const next = await shortcutMenu()
    expect(next.queryByText('Copy')).toBeNull()
    fireEvent.click(next.getByText('Save'))
    await settle()
    expect(send).toHaveBeenCalledWith('studio', { code: 'KeyS', modifiers: ['meta'] })
    request.mockResolvedValueOnce({ remoteDesktop: { shortcuts: { mac: [{ id: 'paste' }] } } })
    const upgraded = await shortcutMenu()
    expect(upgraded.queryByText('Save')).toBeNull()
    expect(upgraded.getByText('Paste')).toBeTruthy()
  } finally {
    localStorage.removeItem('rd.shortcuts.' + JSON.stringify(['studio', 'mac']))
  }
})

it('keeps a newer edit while the previous write and its settings event are in flight', async () => {
  const request = mockShortcutHost({ mac: [] })
  const delayed = Promise.withResolvers<void>()
  mount({}, { hostPlatform: 'darwin' })
  fireEvent.click((await shortcutMenu()).getByText('Edit shortcuts…'))
  await settle()
  const changed = vi.mocked(window.kettu.hosts.onSession).mock.lastCall![0]
  const publish = (items: object[]) =>
    act(() =>
      changed('studio', {
        kind: 'event',
        event: {
          type: 'settings.changed',
          settings: { remoteDesktop: { shortcuts: { mac: items } } },
        },
      } as never),
    )
  const first = [{ id: 'copy' }]
  const second = [...first, { id: 'save' }]
  request
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue({ remoteDesktop: { shortcuts: { mac: second } } })
  fireEvent.click(button('Copy'))
  fireEvent.click(button('Save'))
  await settle()
  expect(request).toHaveBeenCalledTimes(2)
  publish(first)
  expect(button('Remove Save')).toBeTruthy()
  delayed.resolve()
  await settle()
  expect(
    request.mock.calls
      .filter(([, method]) => method === 'settings.update')
      .map(([, , input]) => input.patch.remoteDesktop.shortcuts.mac),
  ).toEqual([first, second])
  expect(button('Remove Save')).toBeTruthy()
  publish([{ id: 'paste' }])
  expect(button('Remove Paste')).toBeTruthy()
})

it('does not open a local copy on a failed read and retries failed writes on the host', async () => {
  const request = mockShortcutHost({ mac: [] })
  request.mockRejectedValueOnce(new Error('Disconnected'))
  mount({}, { hostPlatform: 'darwin' })
  const menu = await shortcutMenu()
  expect(menu.queryByText('Copy')).toBeNull()
  fireEvent.click(menu.getByText(/Retry/))
  await settle()
  fireEvent.click(menu.getByText('Edit shortcuts…'))
  await settle()
  request.mockRejectedValueOnce(new Error('Unavailable'))
  fireEvent.click(button('Copy'))
  await settle()
  expect(screen.getByRole('alert').textContent).toContain('Couldn’t save shortcuts.')
  fireEvent.click(button('Retry'))
  await settle()
  expect(request).toHaveBeenLastCalledWith('studio', 'settings.update', {
    patch: { remoteDesktop: { shortcuts: { mac: [{ id: 'copy' }] } } },
  })
  expect(screen.queryByRole('alert')).toBeNull()
})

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
  mount({
    displays: [0, 1].map((index) => ({
      index,
      id: index,
      primary: index === 0,
      name: String(index),
      width: 640,
      height: 480,
      scaleFactor: 1,
    })),
  })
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
  const target = {
    hostId: 'studio',
    hostName: 'Studio',
    mode: 'control',
    quality: 'auto',
    routeKind: 'p2p',
  } as const
  store.setState({ byKey: { [key]: createEmptySnapshot(key, 'studio', 'Studio', 'jpeg') } })
  render(
    <TooltipProvider>
      <ScreenRoot target={target} />
    </TooltipProvider>,
  )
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
  const target = {
    hostId: 'studio',
    hostName: 'Studio',
    mode: 'view',
    quality: 'auto',
    routeKind: 'p2p',
    watchOnly: 'user',
    replaces: 'previous',
  } as const
  render(
    <TooltipProvider>
      <ScreenRoot target={target} />
    </TooltipProvider>,
  )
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
