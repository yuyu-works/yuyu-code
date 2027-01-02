import type { FileProgress, PageFileCall } from '@shared/remote-desktop-files'
import type {
  RemoteDesktopViewerInbound,
  RemoteDesktopViewerToHostControl,
  SystemKeyEvent,
} from '@shared/remote-desktop'
import { clipFrame, imageInfo } from '@shared/remote-desktop-clip'
import type { ClipWrite } from '@shared/remote-desktop-clip-lane'
import { readFileSync } from 'node:fs'
import { PictureInPictureExitIcon } from '@hugeicons/core-free-icons'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hostSettingsPart } from '@shared/remote/host-admin'
import vectors from '@shared/remote/rd-shortcut-vectors.json'
import { shortcutEvents } from '@shared/remote-desktop-shortcuts'
import type { RemoteDesktopShortcuts, ShortcutPreset } from '@shared/remote-desktop-shortcuts'
import type { ScreenHandover } from '@shared/screen-window'
import { SIGNED_OUT, type AccountStatus } from '@shared/account'
import type { WebHost } from '@renderer/stores/web-host'
import { useAccountStore } from '@renderer/stores/account'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { WebSettings, type SettingsLink } from '@renderer/web/settings'
import { parseHostStatus, type HostConnection } from '@shared/remote/hosts'
import type { LinkState } from '@shared/remote/link'
import { HostPool } from '@renderer/web/host-pool'
import { useFleetUpdatesStore } from '@renderer/stores/fleet-updates'
import { useHostsStore } from '@renderer/stores/hosts'
import { reduceWebHost, useWebHostStore } from '@renderer/stores/web-host'
import ComputerPane from '@renderer/features/computer/computer-pane'
import * as hostApi from '@renderer/lib/host'
import * as platform from '@renderer/lib/platform'
import { useThreadsStore } from '@renderer/stores/threads'
import { RemoteDesktopPage } from '@renderer/features/remote-desktop/remote-desktop-page'
import { useRemoteDesktopAvailability } from '@renderer/features/remote-desktop/remote-desktop-availability'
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
  online: new Set<() => void>(),
  onHostOnline(listener: () => void): () => void {
    standalone.online.add(listener)
    return () => standalone.online.delete(listener)
  },
  changed: new Set<() => void>(),
  onShortcutsChanged(listener: () => void): () => void {
    standalone.changed.add(listener)
    return () => standalone.changed.delete(listener)
  },
  taken: vi.fn(),
  failed: vi.fn(),
  giveBack: vi.fn(),
  onAskedBack: () => () => {},
  onOwner: () => () => {},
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
  if (value.client === 'web') {
    vi.spyOn(platform, 'isWeb', 'get').mockReturnValue(true)
    vi.spyOn(platform, 'isHosted', 'get').mockReturnValue(value.hosted === true)
  }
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
const initialRestarts = useFleetUpdatesStore.getState().restartSessions
const initialHome = useWebHostStore.getState().host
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
  useWebHostStore.setState({ host: initialHome, actions: null })
  vi.unstubAllGlobals()
  useFleetUpdatesStore.setState({ restartSessions: initialRestarts })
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

function patch(update: Partial<Snapshot>, id = key) {
  act(() => {
    store.setState({ byKey: { [id]: { ...store.getState().byKey[id]!, ...update } } })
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

function renderViewerStyles(path = '../features/remote-desktop/remote-desktop-viewer.css') {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  render(<style>{read(path)}</style>)
}

type FileSurface = 'page' | 'standalone' | 'pane'

function fileSession(inspect: PageFileCall) {
  const skip = MotionGlobalConfig.skipAnimations
  vi.mocked(sessions.attachRemoteDesktopViewer).mockRestore()
  vi.mocked(sessions.detachRemoteDesktopViewer).mockRestore()
  const writeClip = vi.fn<ClipWrite>(async () => {})
  const send = vi.fn<(message: RemoteDesktopViewerToHostControl) => void>()
  let fresh = false
  let emit!: (message: RemoteDesktopViewerInbound) => void
  const api = window.kettu.remoteDesktop
  Object.assign(window.kettu, {
    remoteDesktop: {
      ...api,
      clipboard: { files: inspect, read: async () => ({ kind: 'none' }), write: async () => {} },
    },
  })
  expect(window.kettu.remoteDesktop.clipboard?.files).toBe(inspect)
  sessions.resetRemoteDesktopSessionsForTest({
    openBinaryViewer: () => ({
      send,
      writeClip,
      onMessage: (fn) => {
        fresh = true
        emit = fn
        return () => {}
      },
      close() {},
    }),
    supportsWebCodecs: () => false,
    request: vi.fn().mockResolvedValue({}),
    subscribe: () => () => {},
  })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
  const clearRect = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage() {},
    clearRect,
  } as never)

  let seq = 0
  const ready = (surface: FileSurface) => {
    if (!fresh) return
    fresh = false
    emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    emit({
      type: 'control',
      message: {
        type: 'session.ready',
        viewerId: 'v',
        mode: surface === 'pane' ? 'view' : 'control',
        codec: 'jpeg',
        hardware: false,
        width: 800,
        height: 600,
        displays: [],
        activeDisplayIndex: 0,
        clipboard: true,
        capabilities: ['clipboard.image', 'clipboard.files'],
      },
    })
  }
  const mount = async (surface: FileSurface) => {
    if (surface === 'pane') MotionGlobalConfig.skipAnimations = true
    const { container } = render(
      <TooltipProvider>
        {surface === 'pane' ? (
          <ComputerPane panel="running" />
        ) : surface === 'page' ? (
          <RemoteDesktopPage hostId="studio" hostName="Studio" />
        ) : (
          <ScreenRoot
            target={{
              hostId: 'studio',
              hostName: 'Studio',
              mode: 'control',
              quality: 'auto',
              routeKind: 'p2p',
            }}
          />
        )}
      </TooltipProvider>,
    )
    await act(async () => {
      ready(surface)
      emit({
        type: 'video',
        packet: {
          kind: 'jpeg',
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: false,
          seq: ++seq,
          timestampUs: seq,
          width: 800,
          height: 600,
          payload: new Uint8Array([255, 216, 255, 217]),
        },
      })
      await settle()
    })
    expect(store.getState().byKey[key]?.hasFirstFrame).toBe(true)

    return container
  }
  const close = () => {
    cleanup()
    MotionGlobalConfig.skipAnimations = skip
    sessions.resetRemoteDesktopSessionsForTest()
    Object.assign(window.kettu, { remoteDesktop: api })
    vi.unstubAllGlobals()
  }
  return {
    writeClip,
    send,
    mount,
    ready,
    close,
    clearRect,
    offer: (id: number) => {
      const data = new TextEncoder().encode(
        JSON.stringify({ kind: 'files', count: 1, names: ['a'], total: 1 }),
      )
      act(() => emit({ type: 'clip', viewerId: 'v', data: clipFrame(1, id, 1, data) }))
    },
    lock: () =>
      emit({
        type: 'control',
        message: { type: 'notice', code: 'screen_locked', message: '', afterSeq: seq },
      }),
    emit: (event: RemoteDesktopViewerInbound) => emit(event),
  }
}

it('forwards Tab, Escape and Enter while the remote computer offers files', async () => {
  const { mount, emit, offer, send, writeClip, close } = fileSession(async () => null)
  try {
    const container = await mount('page')
    const input = container.querySelector('textarea')!
    input.focus()
    act(() => emit({ type: 'clip', viewerId: 'v', open: true, files: true }))
    offer(1)
    const receive = button('Get files')
    const keys = ['Tab', 'Escape', 'Enter', 'Space']
    for (const code of keys) {
      const key = code === 'Space' ? ' ' : code
      fireEvent.keyDown(document.activeElement!, { key, code })
      fireEvent.keyUp(document.activeElement!, { key, code })
    }
    const sent = send.mock.calls.flatMap(([m]) =>
      m.type === 'input' && m.event.kind === 'key' ? [[m.event.code, m.event.action]] : [],
    )
    expect(sent).toEqual(
      keys.flatMap((code) => [
        [code, 'down'],
        [code, 'up'],
      ]),
    )
    expect(document.activeElement).toBe(input)
    expect(button('Get files')).toBe(receive)
    expect(writeClip).not.toHaveBeenCalled()
  } finally {
    close()
  }
})

it.each(['confirmFiles', 'files'] as const)('keeps confirmation keys local for %s', (kind) => {
  vi.spyOn(sessions, 'ownsClipboard').mockReturnValue(true)
  const send = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  const release = vi.spyOn(sessions, 'releaseRemoteDesktopInputs')
  const { container } = mount()
  const input = container.querySelector('textarea')!
  const dismiss = () => patch({ clipboardNotice: null })
  const accept = vi.fn(() => patch({ clipboardNotice: { kind: 'fileProgress' } }))
  const cancel = vi.fn(dismiss)
  const offer = () => patch({ clipboardNotice: { kind, count: 2, total: 10, accept, cancel } })
  const press = (key: string, code = key, shiftKey = false) => {
    fireEvent.keyDown(document.activeElement!, { key, code, shiftKey })
    fireEvent.keyUp(document.activeElement!, { key, code, shiftKey })
  }
  const enterBar = (backwards = false) => {
    if (kind === 'files') button(backwards ? 'Get files' : 'Cancel').focus()
    press('Tab', 'Tab', backwards)
  }
  input.focus()
  offer()
  enterBar()
  expect(document.activeElement).toBe(button(kind === 'files' ? 'Get files' : 'Send'))
  press('Tab', 'Tab', true)
  expect(document.activeElement).toBe(button('Cancel'))
  expect(release).not.toHaveBeenCalled()
  press('Escape')
  expect(cancel).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(input)
  offer()
  enterBar(true)
  expect(document.activeElement).toBe(button('Cancel'))
  press(' ', 'Space')
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(input)
  offer()
  enterBar()
  press('Enter')
  expect(accept).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(input)
  expect(send).not.toHaveBeenCalled()
  press('Tab')
  press('Escape')
  offer()
  press('a', 'KeyA')
  enterBar()
  press('b', 'KeyB')
  expect(send.mock.calls.map(([, action, key]) => [action, key.code])).toEqual(
    ['Tab', 'Escape', 'KeyA', 'KeyB'].flatMap((code) => [
      ['down', code],
      ['up', code],
    ]),
  )
  dismiss()
  expect(document.activeElement).toBe(input)
})

it('returns focus before a click replaces Send with progress', () => {
  vi.spyOn(sessions, 'ownsClipboard').mockReturnValue(true)
  const send = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  const { container } = mount()
  const input = container.querySelector('textarea')!
  const accept = vi.fn(() => {
    expect.soft(document.activeElement).toBe(input)
    patch({ clipboardNotice: { kind: 'fileProgress' } })
  })
  input.focus()
  patch({ clipboardNotice: { kind: 'confirmFiles', count: 1, total: 1, accept, cancel: vi.fn() } })
  fireEvent.keyDown(input, { key: 'Tab', code: 'Tab' })
  const submit = button('Send')
  fireEvent.keyUp(submit, { key: 'Tab', code: 'Tab' })
  expect(document.activeElement).toBe(submit)
  fireEvent.mouseDown(submit)
  fireEvent.click(submit)
  expect(accept).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(input)
  fireEvent.keyDown(document.activeElement!, { key: 'a', code: 'KeyA' })
  fireEvent.keyUp(document.activeElement!, { key: 'a', code: 'KeyA' })
  expect(send.mock.calls.map(([, action]) => action)).toEqual(['down', 'up'])
})

it('leaves composing keys to the input method while confirming a send', () => {
  vi.spyOn(sessions, 'ownsClipboard').mockReturnValue(true)
  const { container } = mount()
  const input = container.querySelector('textarea')!
  const cancel = vi.fn()
  input.focus()
  patch({ clipboardNotice: { kind: 'confirmFiles', count: 1, total: 1, accept: vi.fn(), cancel } })
  const compose = (type: string, data: string) =>
    fireEvent(input, Object.assign(new Event(type, { bubbles: true }), { data }))
  compose('compositionstart', 'n')
  expect(input.hasAttribute('data-composing')).toBe(true)
  for (const key of ['Escape', 'Tab']) {
    const event = { key, code: key, isComposing: true }
    expect.soft(fireEvent.keyDown(input, event)).toBe(true)
    fireEvent.keyUp(input, event)
  }
  expect(document.activeElement).toBe(input)
  expect(cancel).not.toHaveBeenCalled()
  compose('compositionend', '')
  expect(input.hasAttribute('data-composing')).toBe(false)
  fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' })
  fireEvent.keyUp(input, { key: 'Escape', code: 'Escape' })
  expect(cancel).toHaveBeenCalledOnce()
})

it('keeps shortcut capture while tabbing into a confirmation, then releases it at the toolbar', async () => {
  vi.spyOn(sessions, 'ownsClipboard').mockReturnValue(true)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const api = window.kettu.remoteDesktop
  const stop = vi.fn()
  const capture = vi.fn(() => stop)
  Object.assign(window.kettu, { remoteDesktop: { ...api, systemKeys: { capture } } })
  try {
    const { container } = mount()
    const input = container.querySelector('textarea')!
    const shortcuts = container.querySelector<HTMLButtonElement>('.k-rd-bar-shortcuts')!
    await click((await shortcutMenu()).getByRole('menuitemcheckbox'))
    input.focus()
    expect(capture).toHaveBeenCalledOnce()
    patch({
      clipboardNotice: {
        kind: 'confirmFiles',
        count: 1,
        total: 2,
        accept: vi.fn(),
        cancel: vi.fn(),
      },
    })
    fireEvent.keyDown(input, { key: 'Tab', code: 'Tab' })
    expect(document.activeElement).toBe(button('Send'))
    expect(document.activeElement?.closest('[data-captures-keys]')).toBeTruthy()
    expect(stop).not.toHaveBeenCalled()
    shortcuts.focus()
    expect(stop).toHaveBeenCalledOnce()
  } finally {
    Object.assign(window.kettu, { remoteDesktop: api })
  }
})

it.each([
  ['a missing display', { notice: { code: 'no_active_display', message: '' } }],
  ['a legacy lock', { locked: 'dark' }],
  ['a lost permission', { notice: { code: 'permission_lost', message: '' } }],
] as const)('lets go of system keys while %s covers the picture', async (reason, covered) => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const api = window.kettu.remoteDesktop
  const stop = vi.fn()
  const capture = vi.fn(() => stop)
  Object.assign(window.kettu, { remoteDesktop: { ...api, systemKeys: { capture } } })
  try {
    const { container } = mount()
    await click((await shortcutMenu()).getByRole('menuitemcheckbox'))
    container.querySelector('textarea')!.focus()
    expect(capture).toHaveBeenCalledOnce()
    // The last painted picture stays known under the cover.
    patch(covered)
    expect(store.getState().byKey[key]!.hasFirstFrame).toBe(true)
    expect(stop).toHaveBeenCalledOnce()
    expect(capture).toHaveBeenCalledOnce()
    if (reason === 'a lost permission') {
      fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss' }))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(document.activeElement).toBe(container.querySelector('textarea'))
      expect(capture).toHaveBeenCalledOnce()
    }
    patch({ notice: null, locked: null })
    expect(capture).toHaveBeenCalledTimes(2)
    // A sleeping display still takes the key that wakes it.
    patch({ hasFirstFrame: false, notice: { code: 'display_asleep', message: '' } })
    expect(capture.mock.calls.length - stop.mock.calls.length).toBe(1)
  } finally {
    Object.assign(window.kettu, { remoteDesktop: api })
  }
})

it('distinguishes a lock frame boundary of zero from a legacy host', () => {
  mount({ locked: 'dark', hasFirstFrame: false })
  expect(screen.getByText(/Unlock it at the computer itself/)).toBeTruthy()
  patch({ lockAfterSeq: 0 })
  expect(screen.getByText('Waiting for the lock screen')).toBeTruthy()
  expect(screen.queryByText(/Unlock it at the computer itself/)).toBeNull()
  patch({ locked: 'pictured', hasFirstFrame: true })
  expect(screen.getByText('The other computer is locked')).toBeTruthy()
  expect(screen.queryByText(/Unlock it at the computer itself/)).toBeNull()
  patch({ lockAfterSeq: undefined })
  expect(screen.getByText(/Unlock it at the computer itself/)).toBeTruthy()
})

it('names the selected display and quality and closes their individual menus on selection', async () => {
  const select = vi.spyOn(sessions, 'selectRemoteDesktopDisplay').mockResolvedValue()
  const quality = vi.spyOn(sessions, 'changeRemoteDesktopQuality').mockResolvedValue()
  mount({
    displays: [0, 1].map((index) => ({
      index,
      id: index,
      primary: !index,
      name: String(index),
      width: 800,
      height: 600,
      scaleFactor: 1,
    })),
  })
  for (const [name, option] of [
    ['Display 1', 'Display 2'],
    ['Quality', 'Crisp'],
  ] as const) {
    const trigger = button(name)
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    await settle()
    fireEvent.click(within(screen.getByRole('menu')).getByText(option))
    await settle()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  }
  expect(select).toHaveBeenCalledWith('studio', 1)
  expect(quality).toHaveBeenCalledWith('studio', 'crisp')
  patch({ quality: 'crisp', activeDisplayIndex: 1 })
  expect(button('Display 2')).toBeTruthy()
  expect(button('Quality, Crisp')).toBeTruthy()
})

it.each(['page', 'standalone'] as const)(
  'accepts drops only on the negotiated file lane in the %s',
  async (surface) => {
    const finished = Promise.withResolvers<'done'>()
    let report: FileProgress | undefined
    const inspect = vi.fn<PageFileCall>(async (request, _drop, progress) => {
      if (request.op === 'transfer') {
        report = progress
        return finished.promise
      }
      if (request.op === 'retry') {
        finished.resolve('done')
        return 'done'
      }
      if (request.op === 'inspect')
        return { source: 'selection', offer: { kind: 'files', names: ['a'], count: 1, total: 1 } }
      return null
    })
    const { mount, emit, send, writeClip, close } = fileSession(inspect)
    try {
      const container = await mount(surface)
      const stage = container.querySelector('.k-rd-stage')!
      renderViewerStyles()
      const dataTransfer = { files: [new File(['x'], 'a')], types: ['Files'], dropEffect: 'none' }
      const drop = () => {
        const event = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
        return fireEvent(stage, event)
      }
      const lane = (open: boolean, files: boolean) =>
        act(() => emit({ type: 'clip', viewerId: 'v', open, files }))
      expect(fireEvent.dragOver(stage, { dataTransfer })).toBe(true)
      const hint = 'Drop to save in Downloads on the other computer'
      expect(screen.queryByText(hint)).toBeNull()
      lane(true, false)
      expect(drop()).toBe(true)
      expect(inspect).not.toHaveBeenCalled()
      lane(true, true)
      const over = () => fireEvent.dragOver(stage, { dataTransfer })
      expect(over()).toBe(false)
      const overlay = screen.getByText(hint)
      expect.soft(stage.contains(overlay)).toBe(true)
      expect.soft(getComputedStyle(overlay).position).toBe('absolute')
      expect.soft(getComputedStyle(overlay).pointerEvents).toBe('none')
      fireEvent.dragLeave(stage)
      expect(screen.queryByText(hint)).toBeNull()
      over()
      fireEvent.dragEnd(stage)
      expect(screen.queryByText(hint)).toBeNull()
      over()
      expect(drop()).toBe(false)
      expect(screen.queryByText(hint)).toBeNull()
      await settle()
      expect(inspect).toHaveBeenCalledTimes(1)
      expect(writeClip).toHaveBeenCalledTimes(1)
      expect(writeClip.mock.calls[0]![1][3]).toBe(0)
      const id = new DataView(writeClip.mock.calls[0]![1].buffer).getUint32(4)
      await act(async () => {
        emit({
          type: 'control',
          message: { type: 'clipboard.files', id, status: 'ready', token: 'a'.repeat(32) },
        })
        await settle()
      })
      act(() => report?.('connection_lost'))
      expect(
        screen.getByText('File transfer failed: The connection was lost and did not come back.'),
      ).toBeTruthy()
      const retry = button('Try again')
      expect(fireEvent.mouseDown(retry)).toBe(false)
      fireEvent.click(retry)
      await settle()
      expect(inspect.mock.calls.map(([r]) => r.op)).toEqual(['inspect', 'transfer', 'retry'])
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'clipboard.files', id }))
      act(() =>
        emit({ type: 'control', message: { type: 'clipboard.files', id, status: 'dropped' } }),
      )
      expect(button('Show on other computer')).toBeTruthy()
      lane(false, false)
      expect(fireEvent.dragOver(stage, { dataTransfer })).toBe(true)
      expect(drop()).toBe(true)
      expect(inspect.mock.calls.map(([r]) => r.op)).toEqual([
        'inspect',
        'transfer',
        'retry',
        'settle',
      ])
    } finally {
      close()
    }
  },
)

function setPaneOwner(owner: 'you' | 'agent') {
  const computer = {
    app: null,
    ask: null,
    control: owner,
    remoteHost: { hostId: 'studio', hostName: 'Studio' },
  }
  useThreadsStore.setState({
    replicas: {
      running: { state: { session: { computer, turnStartedAt: 1 }, order: [], byId: {} } },
    } as never,
  })
}

it('keeps Space on the pane retry and cancel buttons local', async () => {
  const replicas = useThreadsStore.getState().replicas
  setPaneOwner('you')
  vi.spyOn(sessions, 'canControlPane').mockReturnValue(true)
  vi.spyOn(sessions, 'ownsClipboard').mockReturnValue(true)
  const send = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  const { mount, close } = fileSession(async () => null)
  try {
    const container = await mount('pane')
    patch({
      mode: 'control',
      clipboardNotice: {
        kind: 'fileRetry',
        failure: 'unreachable',
        retry: vi.fn(),
        cancel: vi.fn(),
      },
    })
    const space = (target: Element) => {
      fireEvent.keyDown(target, { key: ' ', code: 'Space' })
      fireEvent.keyUp(target, { key: ' ', code: 'Space' })
    }
    for (const name of ['Try again', 'Cancel']) {
      const action = within(container).getByRole('button', { name })
      action.focus()
      space(action)
    }
    expect(send).not.toHaveBeenCalled()
    const input = container.querySelector('textarea')!
    input.focus()
    space(input)
    space(container.querySelector('canvas')!)
    expect(send.mock.calls.map(([, action]) => action)).toEqual(['down', 'up', 'down', 'up'])
  } finally {
    close()
    useThreadsStore.setState({ replicas })
  }
})

it.each([
  ['page', 'en'],
  ['page', 'zh-CN'],
  ['pane', 'en'],
  ['pane', 'zh-CN'],
  ['standalone', 'en'],
] as const)(
  'distinguishes numbered locks, unlock and legacy locks in the %s (%s)',
  async (surface, language) => {
    await applyLanguage(language)
    const zh = language === 'zh-CN'
    const waiting = zh ? '正在等锁屏画面' : 'Waiting for the lock screen'
    const legacy = zh ? /请到电脑前解锁/ : /Unlock it at the computer itself/
    const replicas = useThreadsStore.getState().replicas
    if (surface === 'pane') setPaneOwner('agent')
    const { mount, ready, emit, close } = fileSession(async () => null)
    const notice = (code: 'screen_locked' | 'screen_unlocked', afterSeq?: number) =>
      act(() => emit({ type: 'control', message: { type: 'notice', code, message: '', afterSeq } }))
    try {
      const container = await mount(surface)
      const cover = () => container.querySelector('[data-locked]')
      notice('screen_locked', 0)
      expect(store.getState().byKey[key]?.locked).toBe('pictured')
      if (surface !== 'pane')
        expect(
          screen.getByText(zh ? '对方电脑已锁屏' : 'The other computer is locked'),
        ).toBeTruthy()
      expect(screen.queryByText(legacy)).toBeNull()

      act(() => sessions.reconnectRemoteDesktopSession('studio', 'Studio'))
      expect(store.getState().byKey[key]?.lockAfterSeq).toBeUndefined()
      act(() => ready(surface))
      notice('screen_locked', 0)
      expect(store.getState().byKey[key]?.lockAfterSeq).toBe(0)
      expect(cover()?.textContent).toContain(waiting)
      expect(screen.queryByText(legacy)).toBeNull()
      notice('screen_unlocked')
      expect(cover()?.textContent).toBe(zh ? '正在等新画面' : 'Waiting for a new picture')

      notice('screen_locked', 0)
      expect(cover()?.textContent).toContain(waiting)
      notice('screen_locked')
      expect(store.getState().byKey[key]?.lockAfterSeq).toBeUndefined()
      expect(cover()?.textContent).toMatch(legacy)
      expect(screen.queryByText(waiting)).toBeNull()
    } finally {
      close()
      useThreadsStore.setState({ replicas })
    }
  },
)

it.each([
  ['page', 'pane'],
  ['standalone', 'pane'],
  ['pane', 'page'],
  ['pane', 'standalone'],
] as const)(
  'takes files only on the controlling canvas after a handoff from %s to %s',
  async (from, to) => {
    const replicas = useThreadsStore.getState().replicas
    setPaneOwner('agent')
    vi.spyOn(hostApi, 'host').mockResolvedValue(undefined)
    const { mount, emit, offer, writeClip, close, clearRect, lock } = fileSession(async () => null)
    const wants = () =>
      writeClip.mock.calls.flatMap(([, data]) =>
        data[1] === 2 ? [new DataView(data.buffer, data.byteOffset).getUint32(4)] : [],
      )
    const take = (container: HTMLElement) =>
      within(container).queryByRole('button', { name: 'Get files' })
    const attach = async (surface: FileSurface) => {
      const container = await mount(surface)
      if (surface === from || surface === 'standalone')
        act(() => emit({ type: 'clip', viewerId: 'v', open: true, files: true }))
      if (surface === 'pane') {
        await act(async () =>
          fireEvent.click(within(container).getAllByRole('button', { name: 'Take over' })[0]!),
        )
        offer(8)
        expect(take(container)).toBeNull()
        act(() => setPaneOwner('you'))
        if (store.getState().byKey[key]?.mode !== 'control')
          act(() =>
            emit({
              type: 'control',
              message: {
                type: 'mode.changed',
                viewerId: 'v',
                mode: 'control',
                activeController: null,
              },
            }),
          )
        expect(container.querySelector('.kp-cwin--interactive')).toBeTruthy()
      }
      return container
    }
    try {
      const previous = await attach(from)
      offer(10)
      const old = take(previous)
      expect(old).toBeTruthy()
      const notice = store.getState().byKey[key]?.clipboardNotice
      // Leave the old view mounted while the second canvas acquires the same computer.
      const current = await attach(to)
      expect(take(previous)).toBeNull()
      fireEvent.click(old!)
      act(() => {
        if (notice?.kind === 'files') notice.accept()
      })
      expect(wants()).toEqual([])
      // A still-live lane can keep its offer. Opening a new lane retires it.
      const retained = from === 'pane' && to === 'page'
      if (retained) {
        const moved = take(current)
        expect(moved).toBeTruthy()
        act(() => {
          fireEvent.click(moved!)
          fireEvent.click(moved!)
        })
        expect(wants()).toEqual([10])
      } else expect(take(current)).toBeNull()
      offer(12)
      expect(take(previous)).toBeNull()
      const fresh = take(current)
      expect(fresh).toBeTruthy()
      const input = current.querySelector('textarea')!
      input.focus()
      fireEvent.keyDown(input, { key: 'Tab', code: 'Tab' })
      fireEvent.keyUp(document.activeElement!, { key: 'Tab', code: 'Tab' })
      expect(document.activeElement).toBe(input)
      expect(take(current)).toBe(fresh)
      act(() => {
        fireEvent.click(fresh!)
        fireEvent.click(fresh!)
      })
      expect(wants()).toEqual(retained ? [10, 12] : [12])
      act(lock)
      expect(clearRect).toHaveBeenCalledOnce()
      offer(14)
      expect(take(current)).toBeNull()
      act(() => {
        emit({ type: 'control', message: { type: 'notice', code: 'screen_unlocked', message: '' } })
        emit({
          type: 'control',
          message: { type: 'mode.changed', viewerId: 'v', mode: 'view', activeController: null },
        })
      })
      offer(16)
      expect(take(current)).toBeNull()
      expect(wants()).toEqual(retained ? [10, 12] : [12])
    } finally {
      close()
      useThreadsStore.setState({ replicas })
    }
  },
)

it('routes captured paste events and protects the local copy made after window blur', async () => {
  vi.mocked(sessions.attachRemoteDesktopViewer).mockRestore()
  vi.mocked(sessions.detachRemoteDesktopViewer).mockRestore()
  const api = window.kettu.remoteDesktop
  let stamp = 1
  const sequence = vi.fn(async () => stamp)
  const image = vi.fn(async () => {})
  Object.assign(window.kettu, {
    remoteDesktop: {
      ...api,
      clipboard: { sequence, image, read: async () => ({ kind: 'none' }), write: async () => {} },
    },
  })
  const sent: RemoteDesktopViewerToHostControl[] = []
  const writeClip = vi.fn(async () => {})
  let emit!: (event: RemoteDesktopViewerInbound) => void
  sessions.resetRemoteDesktopSessionsForTest({
    openBinaryViewer: () => ({
      send: (m) => {
        sent.push(m)
      },
      writeClip,
      onMessage: (fn) => {
        emit = fn
        return () => {}
      },
      close() {},
    }),
    supportsWebCodecs: () => false,
    request: vi.fn().mockResolvedValue({}),
    subscribe: () => () => {},
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never)
  try {
    const { container } = render(
      <TooltipProvider>
        <RemoteDesktopViewer hostId="studio" name="Studio" routeKind="relay" />
      </TooltipProvider>,
    )
    await act(async () => {
      emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
      emit({
        type: 'control',
        message: {
          type: 'session.ready',
          viewerId: 'v',
          mode: 'control',
          codec: 'jpeg',
          hardware: false,
          width: 800,
          height: 600,
          displays: [],
          activeDisplayIndex: 0,
          clipboard: true,
          capabilities: ['clipboard.image'],
        },
      })
      emit({
        type: 'video',
        packet: {
          kind: 'jpeg',
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: false,
          seq: 1,
          timestampUs: 1,
          width: 800,
          height: 600,
          payload: new Uint8Array([255, 216, 255, 217]),
        },
      })
      await settle()
    })
    await click((await shortcutMenu()).getByRole('menuitemcheckbox'))
    const sink = container.querySelector('textarea.k-rd-ime-sink')!
    const v = {
      code: 'KeyV',
      key: 'v',
      ...(window.kettu.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }),
    }
    const png = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    const photo = new File([png], 'image.png', { type: 'image/png' })
    const keys = () =>
      sent.flatMap((m) =>
        m.type === 'input' && m.event.kind === 'key' && m.event.code === 'KeyV'
          ? [m.event.action]
          : [],
      )
    const paste = (text: string, files: File[]) => {
      fireEvent.keyDown(sink, v)
      fireEvent.paste(sink, { clipboardData: { files, getData: () => text } })
      fireEvent.keyUp(sink, v)
    }
    paste('', [])
    paste('', [new File(['a'], 'a.zip', { type: 'application/zip' })])
    paste('text', [photo])
    fireEvent.keyDown(sink, v)
    fireEvent.keyUp(sink, v)
    expect(keys()).toEqual(Array(4).fill(['down', 'up']).flat())
    paste('', [photo])
    expect(keys()).toHaveLength(8)
    fireEvent.pointerLeave(container.querySelector('.k-rd-stage')!)
    expect(sequence).not.toHaveBeenCalled()
    act(() => emit({ type: 'clip', viewerId: 'v', open: true }))
    fireEvent.keyDown(sink, v)
    fireEvent(window, new Event('blur'))
    fireEvent.keyUp(sink, v)
    expect(keys()).toHaveLength(8)
    expect(sequence).toHaveBeenCalledOnce()
    stamp++
    const push = async (data: Uint8Array) =>
      act(async () => {
        emit({ type: 'clip', viewerId: 'v', data })
        await settle()
      })
    await push(
      clipFrame(1, 5, png.length, new TextEncoder().encode(JSON.stringify(imageInfo(png)))),
    )
    await push(clipFrame(3, 5, 0, png))
    expect(image).not.toHaveBeenCalled()
    const notice = store.getState().byKey[key]?.clipboardNotice
    expect(notice?.kind).toBe('imageBlocked')
    fireEvent(window, new Event('focus'))
    await act(async () => {
      if (notice?.kind === 'imageBlocked') await notice.retry()
    })
    expect(image).toHaveBeenCalledOnce()
    await push(
      clipFrame(1, 6, png.length, new TextEncoder().encode(JSON.stringify(imageInfo(png)))),
    )
    await push(clipFrame(3, 6, 0, png))
    expect(image).toHaveBeenCalledTimes(2)
  } finally {
    cleanup()
    sessions.resetRemoteDesktopSessionsForTest()
    Object.assign(window.kettu, { remoteDesktop: api })
    vi.unstubAllGlobals()
  }
})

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
  const quality = document.querySelector('.k-rd-bar-quality')!
  for (const property of ['height', 'fontSize'] as const) {
    expect(getComputedStyle(stats)[property]).toBe(getComputedStyle(quality)[property])
  }
  expect(getComputedStyle(stats).height).toBe('28px')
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

function waitingPage(hostId: string | null, update: Partial<Snapshot> = {}) {
  const id = sessions.remoteDesktopSessionKey(hostId)
  const snapshot = createEmptySnapshot(id, hostId, hostId === null ? 'Home' : 'Studio', 'jpeg')
  store.setState({
    byKey: { [id]: { ...snapshot, phase: 'reconnecting', heldFrame: true, ...update } },
  })
  render(
    <TooltipProvider>
      <RemoteDesktopPage hostId={hostId} />
    </TooltipProvider>,
  )
}

function link(connection: HostConnection) {
  const status = useHostsStore.getState().status!
  const hosts = status.hosts!.map((h) => (h.id === 'studio' ? { ...h, connection } : h))
  act(() => useHostsStore.setState({ status: { ...status, hosts } }))
}

function watchStudio(hostId: string, ownWindow = false) {
  function Availability() {
    useRemoteDesktopAvailability()
    return null
  }
  applyLanguage('zh-CN')
  vi.mocked(sessions.attachRemoteDesktopViewer).mockRestore()
  vi.mocked(sessions.detachRemoteDesktopViewer).mockRestore()
  let emit: (event: RemoteDesktopViewerInbound) => void
  const open = vi.fn(() => ({
    send: vi.fn(),
    close: vi.fn(),
    onMessage(listener: typeof emit) {
      emit = listener
      return () => {}
    },
  }))
  sessions.resetRemoteDesktopSessionsForTest({
    openBinaryViewer: open,
    request: vi.fn().mockResolvedValue({}),
    subscribe: () => () => {},
    supportsWebCodecs: () => false,
  })
  const mounted = render(
    <TooltipProvider>
      {ownWindow ? (
        <ScreenRoot
          target={{
            hostId,
            hostName: 'Studio',
            mode: 'control',
            quality: 'auto',
            routeKind: 'p2p',
          }}
        />
      ) : (
        <>
          <Availability />
          <RemoteDesktopPage hostId={hostId} hostName="Studio" />
        </>
      )}
    </TooltipProvider>,
  )
  act(() => emit({ type: 'phase', phase: 'live', routeKind: 'p2p', viewerId: 'rd_1' }))
  return {
    open,
    closeWindow: mounted.unmount,
    receive: (event: RemoteDesktopViewerInbound) => act(() => emit(event)),
    drop: () => act(() => emit({ type: 'closed', transportDropped: true, routeKind: 'p2p' })),
    unmount() {
      mounted.unmount()
      sessions.resetRemoteDesktopSessionsForTest()
    },
  }
}

it.each(['waiting', 'opening', 'disconnect', 'kicked', 'refused', 'unmount'])(
  'uses a computer return once during standalone recovery (%s)',
  async (state) => {
    vi.useFakeTimers()
    const viewer = watchStudio('studio', true)
    // IPC dispatch snapshots its listeners before a retry can subscribe again.
    const online = () => act(() => [...standalone.online].forEach((notify) => notify()))
    const pass = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    }
    try {
      viewer.drop()
      await pass(0)
      expect(viewer.open).toHaveBeenCalledTimes(2)
      if (state === 'opening') {
        online()
        expect(viewer.open).toHaveBeenCalledTimes(2)
      }
      if (state === 'kicked') viewer.receive({ type: 'closed', reason: 'kicked_by_owner' })
      else if (state === 'refused') {
        viewer.receive({ type: 'error', error: { code: 'forbidden', message: '' } })
      } else {
        viewer.receive({ type: 'error', error: { code: 'host_offline', message: '' } })
        if (state === 'disconnect') act(() => sessions.disconnectRemoteDesktopSession('studio'))
        if (state === 'unmount') viewer.closeWindow()
      }
      if (state === 'opening') expect(viewer.open).toHaveBeenCalledTimes(3)
      await pass(900)
      if (state !== 'opening') online()
      const count = state === 'waiting' || state === 'opening' ? 3 : 2
      expect(viewer.open).toHaveBeenCalledTimes(count)
      if (count === 3)
        viewer.receive({ type: 'phase', phase: 'live', routeKind: 'p2p', viewerId: 'rd_2' })
      expect(standalone.online.size).toBe(0)
      online()
      await pass(100)
      expect(viewer.open).toHaveBeenCalledTimes(count)
    } finally {
      viewer.unmount()
      vi.useRealTimers()
    }
  },
)

it.each([
  ['removed', 'Studio 移除了这台电脑'],
  ['other_account', 'Studio 属于另一个账号'],
  ['folded', 'Studio 属于另一个账号'],
  ['missing', '这台电脑的列表里已经没有 Studio 了。'],
] as const)('keeps the reason after a paired screen is lost (%s)', (reason, message) => {
  const status = useHostsStore.getState().status!
  const show = (update: Partial<typeof status>) =>
    act(() => useHostsStore.setState({ status: { ...status, ...update } }))
  const viewer = watchStudio('studio')
  try {
    link({ state: 'offline' })
    viewer.drop()
    show({ hosts: null })
    expect(store.getState().byKey[key]?.phase).toBe('reconnecting')
    show({ hosts: [], hostsReadFailed: true })
    expect(store.getState().byKey[key]?.phase).toBe('reconnecting')
    show({})
    if (reason === 'missing' || reason === 'folded') {
      show({ hosts: [], otherAccount: 1, newlyFolded: reason === 'folded' ? ['studio'] : [] })
    } else {
      link({ state: 'stopped', reason })
    }
    expect(screen.getByText(message)).toBeTruthy()
    expect(store.getState().byKey[key]).toBeUndefined()
    show({})
    expect(screen.getByText(message)).toBeTruthy()
    expect(viewer.open).toHaveBeenCalledOnce()
  } finally {
    viewer.unmount()
  }
})

it.each([
  ['other_account', false, 'Studio 属于另一个账号'],
  ['removed', false, 'Studio 移除了这台电脑'],
  ['missing', false, '这台电脑的列表里已经没有 Studio 了。'],
  ['removed', true, 'Studio 移除了这台电脑'],
  ['missing', true, '这台电脑的列表里已经没有 Studio 了。'],
] as const)(
  'stops a web secondary viewer for %s (another host folded: %s)',
  async (reason, foldOther, message) => {
    const signal = new Map<string, (state: LinkState) => void>()
    const homeKey = new Uint8Array(32)
    const pool = await HostPool.start({
      home: { hostKey: homeKey },
      hosts: ['Studio', 'Office'].map((name, i) => ({
        name,
        hostKey: new Uint8Array(32).fill(i + 1),
        deviceName: 'Browser',
        relay: { id: name, urls: [] },
      })),
      key: { publicKey: homeKey, privateKey: { x25519: new Uint8Array(32) } },
      client: { kind: 'web', version: '1', platform: 'linux' },
      route: () => ({ dial: async () => Promise.reject(new Error('unused')) }),
      relayOf: () => ({ relay: 'https://relay.example.com' }),
      keep: () => {},
      forget: () => {},
      linked(link, host) {
        vi.spyOn(link, 'start').mockImplementation(() => {})
        vi.spyOn(link, 'onState').mockImplementation((listener) => {
          signal.set(host.name, listener)
          return () => signal.delete(host.name)
        })
      },
    })
    const id = pool.idOf('Studio')!
    const session = sessions.remoteDesktopSessionKey(id)
    const studio = signal.get('Studio')!
    const off = pool.api.onChanged((status) => useHostsStore.setState({ status }))
    studio({
      kind: 'connected',
      welcome: {
        type: 'welcome',
        protocol: 1,
        role: 'owner',
        terminal: true,
        addresses: [],
        features: [],
        device: { id: 'device', name: 'Browser' },
        host: { name: 'Studio', platform: 'linux', version: '1' },
      },
    })
    const online = await pool.api.status()
    const viewer = watchStudio(id)
    try {
      act(() => studio({ kind: 'reconnecting', reason: null, kept: false }))
      viewer.drop()
      expect(store.getState().byKey[session]?.phase).toBe('reconnecting')
      await act(async () => {
        if (foldOther) signal.get('Office')!({ kind: 'stopped', reason: 'other_account' })
        if (reason === 'missing') await pool.api.remove(id)
        else studio({ kind: 'stopped', reason })
      })
      expect(screen.getByText(message)).toBeTruthy()
      expect(store.getState().byKey[session]).toBeUndefined()
      act(() => useHostsStore.setState({ status: online }))
      expect(screen.getByText(message)).toBeTruthy()
      expect(store.getState().byKey[session]).toBeUndefined()
      expect(viewer.open).toHaveBeenCalledOnce()
    } finally {
      viewer.unmount()
      off()
      pool.stop()
    }
  },
)

it('explains a missing link, prioritizes stopping over an update and clears on recovery', () => {
  applyLanguage('zh-CN')
  waitingPage('studio')
  const status = () => screen.getByRole('status').textContent
  expect(status()).toBe('正在重新连接')
  link({ state: 'connecting' })
  expect(screen.getByText('Studio 离线了，上线后会自动接上')).toBeTruthy()
  const restart = {
    fromVersion: '0.2.17',
    targetVersion: '0.2.18',
    startedAt: Date.UTC(2027, 0, 1),
    sawDisconnect: true,
  }
  act(() => useFleetUpdatesStore.setState({ restartSessions: { studio: restart } }))
  expect(screen.getByText('Studio 正在更新鱼鱼 Code，装好后会自动接上')).toBeTruthy()
  const studio = useHostsStore.getState().status!.hosts![0]!
  for (const state of ['connecting', 'offline']) {
    const parsed = parseHostStatus({
      ...studio,
      id: 'a'.repeat(32),
      connection: { state, closing: 'stopping' },
    })
    link(parsed!.connection)
    expect(screen.getByText('Studio 上的鱼鱼 Code 正在退出或重启，回来后会自动接上')).toBeTruthy()
  }
  expect(screen.queryByText(/正在更新/)).toBeNull()
  link({ state: 'online', peer: true })
  expect(status()).toBe('正在重新连接')
  link({ state: 'offline' })
  patch({ phase: 'live', heldFrame: false, hasFirstFrame: true })
  expect(screen.queryByText(/自动接上/)).toBeNull()
})

it.each([null, 'data:image/jpeg;base64,AA=='])(
  'shows the reason before the first picture with poster %s',
  (lastFrameDataUrl) => {
    link({ state: 'offline' })
    waitingPage('studio', { heldFrame: false, lastFrameDataUrl })
    expect(
      screen.getByText(
        'Studio is offline. Remote Desktop will reconnect automatically when it’s back online.',
      ),
    ).toBeTruthy()
  },
)

const home = {
  id: 'home',
  name: 'Home',
  platform: null,
  version: null,
  address: null,
  connection: { state: 'online', peer: true } as const,
  lastOnlineAt: null,
  device: { id: null, name: 'Here' },
}
it('keeps the web home viewer closed after its account changes', () => {
  applyLanguage('zh-CN')
  useWebHostStore.setState({ host: home })
  waitingPage(null)
  const stopped = reduceWebHost(
    home,
    { kind: 'stopped', reason: 'other_account' },
    Date.UTC(2027, 0, 1),
    { relay: 'relay' },
  )
  act(() => useWebHostStore.setState({ host: stopped }))
  expect(screen.getByText('Home 属于另一个账号')).toBeTruthy()
  act(() => useWebHostStore.setState({ host: home }))
  expect(screen.getByText('Home 属于另一个账号')).toBeTruthy()
  expect(sessions.attachRemoteDesktopViewer).toHaveBeenCalledOnce()
})

it('keeps a web home computer’s stopping notice through failed dials', () => {
  const stopped = reduceWebHost(
    home,
    { kind: 'reconnecting', reason: 'stopping', kept: false },
    Date.UTC(2027, 0, 1),
    { relay: 'relay' },
  )
  const retry = reduceWebHost(
    stopped,
    { kind: 'reconnecting', reason: null, kept: false },
    Date.UTC(2027, 0, 1),
    { relay: 'relay' },
  )
  useWebHostStore.setState({ host: retry })
  waitingPage(null)
  expect(
    screen.getByText(
      'Yuyu Code is quitting or restarting on Home. Remote Desktop will reconnect automatically when it’s back.',
    ),
  ).toBeTruthy()
})

it.each(['desktop', 'web'])('shows only measured latency for %s', (client) => {
  const web = client === 'web'
  const id = web ? sessions.remoteDesktopSessionKey(null) : key
  const initial = { rttMs: null, hostStats: null, decodeMs: 6, fps: 30 }
  if (web) {
    applyLanguage('zh-CN')
    useWebHostStore.setState({ host: home })
    waitingPage(null, {
      ...initial,
      phase: 'live',
      hasFirstFrame: true,
      heldFrame: false,
      routeKind: 'p2p',
    })
  } else mount(initial)
  const stats = button(web ? '画面与传输诊断' : 'Stream diagnostics')
  const route = web ? 'P2P 直连' : 'P2P Direct'
  function headline(latency?: string) {
    const parts = latency ? [route, latency, '30 fps'] : [route, '30 fps']
    expect.soft(stats.textContent).toBe(parts.join(''))
    expect.soft(stats.getAttribute('aria-description')).toBe(parts.join(' · '))
  }
  headline()
  fireEvent.click(stats)
  const hud = within(screen.getByRole('dialog'))
  expect(hud.getByText(web ? '端到端延迟' : 'E2E RTT').nextElementSibling?.textContent).toBe('—')
  expect(hud.getByText(web ? '解码耗时' : 'Decode').nextElementSibling?.textContent).toBe('6 ms')
  fireEvent.click(stats)

  const hostStats = {
    rttMs: 0,
    decodeMs: 6,
    fps: 30,
    bitrateBps: 0,
    estimatedBandwidthBps: 0,
    width: 1280,
    height: 720,
    minRttMs: 0,
    queueDelayMs: 0,
    inFlightFrames: 0,
    inFlightBytes: 0,
    droppedFrames: 0,
    keyframesLastMinute: 0,
    idrReasons: { initial: 0, reconfigure: 0, viewerRequest: 0, postEncodeDrop: 0 },
    timing: { captureToEncodeMs: 0, encodeMs: 0, encodeToSendMs: 0, sendMs: 0 },
    hardware: false,
    localCursor: true,
  }
  patch({ decodeMs: null, hostStats }, id)
  headline()
  patch({ hostStats: { ...hostStats, rttMs: 32.6 } }, id)
  headline('33 ms')
  patch({ rttMs: 47 }, id)
  headline('47 ms')
  patch({ ...initial, phase: 'reconnecting', hasFirstFrame: false, heldFrame: true }, id)
  headline()
  patch({ heldFrame: false }, id)
  expect(stats.textContent).toBe('')
  expect(stats.hasAttribute('aria-description')).toBe(false)
  patch({ phase: 'live', hasFirstFrame: true }, id)
  headline()
})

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

it.each(['en', 'zh-CN'] as const)(
  'explains capture failure over a picture and offers reconnect in %s',
  (lang) => {
    applyLanguage(lang)
    const reconnect = vi.spyOn(sessions, 'reconnectRemoteDesktopSession').mockReturnValue(undefined)
    const { container } = mount({ notice: { code: 'capture_failed', message: '' } })
    const retry = lang === 'en' ? 'Reconnect' : '重新连接'
    const dismiss = lang === 'en' ? 'Dismiss' : '关闭提示'
    const message = lang === 'en' ? /Retrying automatically/ : /正在自动重试/
    expect(screen.getByText(message)).toBeTruthy()
    expect(container.querySelector('canvas')).toBeTruthy()
    fireEvent.click(button(dismiss))
    expect(screen.queryByText(message)).toBeNull()
    expect(reconnect).not.toHaveBeenCalled()
    patch({ notice: { code: 'capture_failed', message: '' } })
    expect(screen.getByText(message)).toBeTruthy()
    fireEvent.click(button(retry))
    expect(reconnect).toHaveBeenCalledWith('studio', 'Studio')
    patch({ locked: 'dark' })
    expect(screen.queryByText(message)).toBeNull()
    expect(container.querySelector('[data-locked]')).toBeTruthy()
    patch({ locked: null, notice: null })
    expect(screen.queryByText(message)).toBeNull()
    patch({ notice: { code: 'permission_lost', message: '' } })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toMatch(lang === 'en' ? /its System Settings/ : /它的系统设置/)
    fireEvent.click(within(alert).getByRole('button', { name: dismiss }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(store.getState().byKey[key]!.notice?.code).toBe('permission_lost')
    patch({ notice: { code: 'permission_lost', message: '' } })
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: retry }))
    expect(reconnect).toHaveBeenCalledTimes(2)
  },
)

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

it('keeps the wake hint on a sleeping legacy lock screen', () => {
  const { container } = mount({
    hasFirstFrame: false,
    notice: { code: 'display_asleep', message: '' },
  })
  patch({ locked: 'dark' })
  expect(screen.getByText(/Move the mouse/)).toBeTruthy()
  fireEvent.pointerDown(container.querySelector('canvas')!, { button: 0, pointerId: 1 })
  expect(screen.getByText(/Waiting for the screen to wake/)).toBeTruthy()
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
  expect(screen.getByRole('button', { name: '重新连接' })).toBeTruthy()
})

it.each(['a display change', 'a reconnect'])(
  'discards unfinished composition across %s',
  (change) => {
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
    if (change === 'a reconnect') {
      patch({ phase: 'reconnecting', viewerId: null, heldFrame: true, hasFirstFrame: false })
      patch({ phase: 'live', viewerId: 'next', heldFrame: false, hasFirstFrame: true })
    } else {
      patch({ activeDisplayIndex: 1 })
    }
    expect(input.hasAttribute('data-composing')).toBe(false)
    compose('compositionend', '你')
    expect(send).toHaveBeenCalledTimes(1)
  },
)

async function click(item: string | HTMLElement) {
  fireEvent.click(typeof item === 'string' ? button(item) : item)
  await settle()
}

async function shortcutMenu() {
  fireEvent.keyDown(document.querySelector('.k-rd-bar-shortcuts')!, { key: 'ArrowDown' })
  await settle()
  return within(screen.getByRole('menu'))
}

it.each(['mac', 'windows'])(
  'routes every %s shortcut menu click through the vector key sequence',
  async (os) => {
    const cases = vectors.cases.filter((row) => row.os === os)
    mockShortcutHost({ [os]: cases.map(({ item }) => ({ ...item, hand: true })) })
    const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
    mount({ capabilities: ['input.literal'] }, { hostPlatform: os === 'mac' ? 'darwin' : 'win32' })
    drawCurrentCanvas()
    for (const [i, sample] of cases.entries()) {
      const menu = await shortcutMenu()
      const row = menu.getAllByRole('menuitem')[i]
      expect(row.textContent).toContain(sample.symbolEn)
      await click(row)
      expect(send).toHaveBeenCalledTimes(i + 1)
      expect(send).toHaveBeenLastCalledWith('studio', sample.key, os)
      expect(shortcutEvents(send.mock.calls[i][1])).toEqual(sample.events)
    }
  },
)

it('edits three pinned rows, replaces a preset, then deletes the replacement', async () => {
  let current: object = macFile('copy', 'switchApp', 'undo')
  mockShortcutHost({}).mockImplementation(async (_host, _method, args) => {
    if (args) current = args.patch
    return current
  })
  mount({ capabilities: ['input.literal'] }, { hostPlatform: 'darwin' })
  const menu = await shortcutMenu()
  expect(
    menu
      .getAllByRole('menuitem')
      .slice(0, 3)
      .map((row) => row.textContent),
  ).toEqual(['Copy⌘C', 'Switch app⌘⇥', 'Undo⌘Z'])
  await click(menu.getByText('Manage shortcuts…'))
  await click(button(/Switch app.*⌘⇥/))
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tasks' } })
  await click('Save')
  const pinned = within(screen.getByRole('list', { name: 'At hand' }))
  expect(pinned.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'Copy⌘C',
    'Tasks⌘⇥',
    'Undo⌘Z',
  ])
  await click('Close')
  const next = await shortcutMenu()
  expect(next.queryByText('Switch app')).toBeNull()
  expect(next.getByText('Tasks')).toBeTruthy()
  await click(next.getByText('Manage shortcuts…'))
  await click(button(/Tasks.*⌘⇥/))
  await click('Delete')
  await click('Close')
  const after = await shortcutMenu()
  expect(after.queryByText('Tasks')).toBeNull()
  expect(after.queryByText('Switch app')).toBeNull()
})

it('records application shortcuts locally and carries held modifiers to the manual picker', async () => {
  const request = mockShortcutHost({})
  const capture = vi.fn()
  mockApi({ hosts: window.kettu.hosts, remoteDesktop: { systemKeys: { recording: capture } } })
  mount({}, { hostPlatform: 'darwin' })
  await click((await shortcutMenu()).getByText('Add…'))
  const record = button('Record shortcut')
  const field = screen.getByRole('textbox') as HTMLInputElement
  expect(screen.queryByRole('switch')).toBeNull()
  for (const [key, name] of [
    ['W', 'Close window'],
    ['Q', 'Quit app'],
    ['R', 'Reload'],
    ['H', 'Hide app'],
  ]) {
    if (record.getAttribute('aria-pressed') !== 'true') fireEvent.click(record)
    expect(capture).toHaveBeenLastCalledWith(true)
    expect(fireEvent.keyDown(record, { key, code: 'Key' + key, metaKey: true })).toBe(false)
    expect(field.value).toBe(name)
    expect(capture).toHaveBeenLastCalledWith(false)
  }
  fireEvent.change(field, { target: { value: '' } })
  fireEvent.click(record)
  fireEvent.keyDown(record, { key: 'Shift', code: 'ShiftLeft', shiftKey: true })
  fireEvent.blur(record)
  await click('Pick manually')
  expect(button('Shift').getAttribute('aria-pressed')).toBe('true')
  expect(button('Q').parentElement?.textContent).toBe('QWERTYUIOP')
  expect(button('1').parentElement?.textContent).toBe('1234567890')
  await click('Function keys')
  await click('F24')
  expect(field.value).toBe('')
  expect(screen.queryByRole('switch')).toBeNull()
  await click('Save')
  expect(request).toHaveBeenLastCalledWith('studio', 'settings.update', {
    patch: {
      remoteDesktop: {
        shortcuts: {
          mac: [
            {
              id: expect.stringMatching(/^u-/),
              key: { modifiers: ['shift'], code: 'F24' },
            },
          ],
        },
      },
    },
  })
})

it.each(['record', 'manual'])('restores Start menu with Win alone (%s)', async (mode) => {
  let current: object = { remoteDesktop: { shortcuts: { windows: [] } } }
  const request = mockShortcutHost({}).mockImplementation(async (_host, _method, args) => {
    if (args) current = args.patch
    return current
  })
  mount({}, { hostPlatform: 'win32' })
  await editList()
  await click(button(/Start menu.*Win/))
  await click('Delete')
  expect(current).toEqual({
    remoteDesktop: { shortcuts: { windows: [{ id: 'startMenu', off: true }] } },
  })
  await click('Add')
  const record = button('Record shortcut')
  if (mode === 'record') {
    fireEvent.keyDown(record, { key: 'Meta', code: 'MetaLeft', metaKey: true })
    expect(button('Save').hasAttribute('disabled')).toBe(true)
    fireEvent.keyUp(record, { key: 'Meta', code: 'MetaLeft' })
  } else {
    await click('Pick manually')
    await click('Windows')
    expect(button('Windows').getAttribute('aria-pressed')).toBe('true')
  }
  expect(record.textContent).toBe('Win')
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Start menu')
  expect(button('Save').hasAttribute('disabled')).toBe(false)
  await click('Save')
  expect(request).toHaveBeenLastCalledWith('studio', 'settings.update', {
    patch: { remoteDesktop: { shortcuts: { windows: [] } } },
  })
  expect(button(/Start menu.*Win/)).toBeTruthy()
})

it('renames a pinned Start menu without changing its position or pressing Win twice', async () => {
  const request = mockShortcutHost({ windows: [{ id: 'startMenu', hand: true }] })
  mount({}, { hostPlatform: 'win32' })
  await editList()
  await click(button(/Start menu.*Win/))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Launch' } })
  expect(button('Save').hasAttribute('disabled')).toBe(false)
  await click('Save')
  expect(request.mock.calls.at(-1)![2].patch.remoteDesktop.shortcuts.windows).toEqual([
    {
      id: expect.stringMatching(/^u-/),
      name: 'Launch',
      hand: true,
      key: { code: 'MetaLeft', modifiers: [] },
    },
    { id: 'startMenu', off: true },
  ])
})

it('keeps a standalone Win distinct from a chord and ignores an interrupted press', async () => {
  mockShortcutHost({})
  mount({}, { hostPlatform: 'win32' })
  await click((await shortcutMenu()).getByText('Add…'))
  const record = button('Record shortcut')
  const down = () => fireEvent.keyDown(record, { key: 'Meta', code: 'MetaLeft', metaKey: true })
  const up = () => fireEvent.keyUp(record, { key: 'Meta', code: 'MetaLeft' })
  down()
  fireEvent.keyDown(record, { key: 'Shift', code: 'ShiftLeft', shiftKey: true, metaKey: true })
  fireEvent.keyUp(record, { key: 'Shift', code: 'ShiftLeft', metaKey: true })
  up()
  expect(button('Save').hasAttribute('disabled')).toBe(true)
  down()
  fireEvent.keyDown(record, { key: 'd', code: 'KeyD', metaKey: true })
  up()
  expect(record.textContent).toBe('WinD')
  await click(record)
  down()
  up()
  await click('Pick manually')
  expect(button('Windows').getAttribute('aria-pressed')).toBe('true')
  await click('D')
  expect(record.textContent).toBe('WinD')
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Show desktop')
})

it('keeps a bare Command incomplete on Mac', async () => {
  mockShortcutHost({})
  mount({}, { hostPlatform: 'darwin' })
  await click((await shortcutMenu()).getByText('Add…'))
  const record = button('Record shortcut')
  fireEvent.keyDown(record, { key: 'Meta', code: 'MetaLeft', metaKey: true })
  fireEvent.keyUp(record, { key: 'Meta', code: 'MetaLeft' })
  expect(button('Save').hasAttribute('disabled')).toBe(true)
  await click('Pick manually')
  expect(button('Command').getAttribute('aria-pressed')).toBe('true')
  expect(button('Save').hasAttribute('disabled')).toBe(true)
})

it.each([true, false])('reports a duplicate for an existing preset (pinned=%s)', async (pinned) => {
  const request = mockShortcutHost({ mac: pinned ? [{ id: 'copy', hand: true }] : [] })
  mount({}, { hostPlatform: 'darwin' })
  await click((await shortcutMenu()).getByText('Add…'))
  fireEvent.keyDown(button('Record shortcut'), { key: 'c', code: 'KeyC', metaKey: true })
  await click('Save')
  expect(screen.getByRole('alert').textContent).toBe('You already have this one')
  expect(writes(request)).toEqual([])
})

it('returns to the list without writing an untouched preset', async () => {
  const { request } = await editMac('switchApp')
  await click(button(/Switch app.*⌘⇥/))
  await click('Save')
  expect(writes(request)).toEqual([])
  expect(button('Remove Switch app')).toBeTruthy()
})

it('shows a full menu without allowing an extra shortcut', async () => {
  mockShortcutHost({
    mac: Array.from({ length: 38 }, (_, i) => ({
      id: 'u-' + String(i).padStart(8, '0'),
      key: { code: 'F' + ((i % 24) + 1), modifiers: [i < 24 ? 'alt' : 'shift'] },
    })),
  })
  mount({}, { hostPlatform: 'darwin' })
  const menu = await shortcutMenu()
  expect(menu.getByRole('menuitem', { name: /Add…/ }).getAttribute('aria-disabled')).toBe('true')
  expect(menu.getByText('50 at most')).toBeTruthy()
  expect(menu.getAllByRole('menuitem')).toHaveLength(47)
})

it.each(['locked', 'watch', 'disconnected', 'new host'])(
  'stops sending when the open shortcut menu changes to %s',
  async (change) => {
    mockShortcutHost({})
    const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
    const keyboard = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
    const release = vi.spyOn(sessions, 'releaseRemoteDesktopInputs')
    const viewer = mount({}, { hostPlatform: 'darwin' })
    drawCurrentCanvas()
    const menu = await shortcutMenu()
    expect(release).toHaveBeenCalledWith('studio')
    const row = menu.getByText('Switch app')
    if (change === 'locked') patch({ locked: 'pictured' })
    if (change === 'watch') patch({ mode: 'view' })
    if (change === 'disconnected') patch({ phase: 'reconnecting', viewerId: null })
    if (change === 'new host')
      viewer.rerender(
        <TooltipProvider>
          <RemoteDesktopViewer hostId="next" name="Next" routeKind="relay" />
        </TooltipProvider>,
      )
    fireEvent.click(row)
    fireEvent.keyUp(document.querySelector('.k-rd-stage')!, {
      key: 'w',
      code: 'KeyW',
      metaKey: true,
    })
    expect(send).not.toHaveBeenCalled()
    expect(keyboard).not.toHaveBeenCalled()
    if (change === 'watch') {
      expect(menu.queryByText('Add…')).toBeNull()
      expect(menu.queryByText('Manage shortcuts…')).toBeNull()
    }
  },
)

it('keeps the shortcut editor open while locked, disables saving, and still closes on disconnect or host/account switch', async () => {
  account('one')
  const request = mockShortcutHost({})
  const keyboard = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
  const viewer = mount({}, { hostPlatform: 'darwin' })
  drawCurrentCanvas()
  await click((await shortcutMenu()).getByText('Add…'))
  const dialog = within(screen.getByRole('dialog'))
  const record = button('Record shortcut')
  fireEvent.keyDown(record, { code: 'KeyK', key: 'K', shiftKey: true, metaKey: true })
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Commit' } })

  patch({ locked: 'pictured' })
  await settle()

  expect(screen.getByRole('dialog')).toBeTruthy()
  expect((dialog.getByRole('textbox') as HTMLInputElement).value).toBe('Commit')
  expect(record.textContent).toBe('⇧⌘K')
  expect((button('Save') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(button('Save'))
  expect(writes(request)).toEqual([])
  const stage = document.querySelector('.k-rd-stage')!
  fireEvent.keyDown(stage, { key: 'a', code: 'KeyA' })
  fireEvent.keyUp(stage, { key: 'a', code: 'KeyA' })
  expect(keyboard).not.toHaveBeenCalled()

  patch({ locked: null })
  await settle()
  expect((button('Save') as HTMLButtonElement).disabled).toBe(false)
  expect((dialog.getByRole('textbox') as HTMLInputElement).value).toBe('Commit')
  await click('Save')
  expect(writes(request)).toHaveLength(1)

  await click((await shortcutMenu()).getByText('Manage shortcuts…'))
  patch({ locked: 'dark' })
  await settle()
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect((button('Add') as HTMLButtonElement).disabled).toBe(true)
  expect((button('Copy') as HTMLButtonElement).disabled).toBe(true)

  // Account switch still closes the editor.
  account('two')
  await settle()
  expect(screen.queryByRole('dialog')).toBeNull()

  // Disconnect and host switch still close the editor.
  account('one')
  patch({ locked: null })
  await settle()
  await click((await shortcutMenu()).getByText('Manage shortcuts…'))
  expect(screen.getByRole('dialog')).toBeTruthy()
  patch({ phase: 'reconnecting', viewerId: null })
  await settle()
  expect(screen.queryByRole('dialog')).toBeNull()

  patch({ phase: 'live', viewerId: 'viewer-2' })
  await settle()
  await click((await shortcutMenu()).getByText('Manage shortcuts…'))
  expect(screen.getByRole('dialog')).toBeTruthy()
  viewer.rerender(
    <TooltipProvider>
      <RemoteDesktopViewer hostId="next" name="Next" routeKind="relay" />
    </TooltipProvider>,
  )
  await settle()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('rejects duplicate keys and restores a deleted preset with its original name', async () => {
  const request = mockShortcutHost({
    mac: [
      { id: 'copy', off: true },
      { id: 'u-12345678', key: { code: 'KeyW', modifiers: ['meta'] } },
    ],
  })
  mount({}, { hostPlatform: 'darwin' })
  await click((await shortcutMenu()).getByText('Add…'))
  const record = button('Record shortcut')
  fireEvent.keyDown(record, { key: 'w', code: 'KeyW', metaKey: true })
  await click('Save')
  expect(screen.getByRole('alert').textContent).toBe('You already have this one')
  expect(writes(request)).toEqual([])
  await click(record)
  fireEvent.keyDown(record, { key: 'c', code: 'KeyC', metaKey: true })
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Copy')
  expect(screen.queryByRole('alert')).toBeNull()
  await click('Save')
  expect(writes(request)).toEqual([['u-12345678']])
})

it('shows the last computer write after two devices change the same list', async () => {
  const { request } = await editMac('copy')
  const finish = delayWrite(request, 'success', 'copy', 'undo')
  await click('Undo')
  request.mockResolvedValue(macFile('paste'))
  publishShortcuts(['copy', 'undo'])
  await finish()
  expect(button('Remove Paste')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Remove Undo' })).toBeNull()
  expect(writes(request)).toEqual([['copy', 'undo']])
})

it('hides shortcut editing for a different computer owner', async () => {
  account('one')
  act(() =>
    useHostsStore.setState(({ status }) => ({
      status: { ...status!, hosts: status!.hosts!.map((host) => ({ ...host, account: 'two' })) },
    })),
  )
  mockShortcutHost({})
  mount({}, { hostPlatform: 'darwin' })
  const menu = await shortcutMenu()
  expect(menu.getByText('Switch app')).toBeTruthy()
  expect(menu.queryByText('Add…')).toBeNull()
  expect(menu.queryByText('Manage shortcuts…')).toBeNull()
})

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
  expect(menu.getAllByRole('menuitem')).toHaveLength(9)
  expect(menu.queryByText('Copy')).toBeNull()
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
  mockShortcutHost({
    windows: [{ id: 'u-12345678', name: 'Close window', key: { code: 'F4', modifiers: ['alt'] } }],
  })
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
  let saved: { id: string; hand?: boolean }[] = [{ id: 'save', hand: true }]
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
  await click(menu.getByText('Manage shortcuts…'))
  const dialog = within(screen.getByRole('dialog'))
  await click('Remove Save')
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([])
  await click('Copy')
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([{ id: 'copy', hand: true }])
  fireEvent.click(button('Add'))
  await click('Pick manually')
  await click('Command')
  await click('Other')
  await click('⇥')
  expect((dialog.getByRole('textbox') as HTMLInputElement).value).toBe('Switch app')
  expect(send).not.toHaveBeenCalled()
  const record = button('Record shortcut')
  fireEvent.click(record)
  fireEvent.keyDown(record, { code: 'KeyK', key: 'K', shiftKey: true, metaKey: true })
  expect(keyboard).not.toHaveBeenCalled()
  expect(record.textContent).toBe('⇧⌘K')
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Commit' } })
  await click('Save')
  expect(standalone.shortcuts).toHaveBeenLastCalledWith([
    { id: 'copy', hand: true },
    {
      id: expect.stringMatching(/^u-[a-z0-9]{8}$/),
      name: 'Commit',
      key: { code: 'KeyK', modifiers: ['shift', 'meta'] },
    },
  ])
  expect(dialog.getByText('Commit')).toBeTruthy()
  await click(button(/Commit.*⇧⌘K/))
  await click('Pick manually')
  expect(dialog.queryByRole('switch')).toBeNull()
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Publish' } })
  await click('Save')
  expect(saved[1]).not.toHaveProperty('hand')
  await click('Publish')
  expect(saved[1]).toMatchObject({ name: 'Publish', hand: true })
  await click('Close')
  await click((await shortcutMenu()).getByText('Switch app'))
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'studio',
    { code: 'Tab', modifiers: ['meta'] },
    'mac',
  )
})

function webHost(id: string) {
  const host = { id, account: null, connection: { state: 'online', peer: true } } as WebHost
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
  part.remoteDesktop!.shortcuts = {
    windows: [
      { id: 'switchApp', hand: true },
      { id: 'copy', hand: true },
    ],
  }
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
    patch: {
      remoteDesktop: {
        shortcuts: {
          windows: [
            { id: 'copy', hand: true },
            { id: 'switchApp', hand: true },
          ],
        },
      },
    },
  })
  const newer = structuredClone(part)
  newer.remoteDesktop!.shortcuts = { windows: [{ id: 'startMenu', hand: true }] }
  act(() => web.takeHost(newer))
  await settle()
  expect(button('Remove Start menu')).toBeTruthy()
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
      expect(button(/Couldn’t load.*Try again/)).toBeTruthy()
    } else {
      expect(screen.getByRole('alert').textContent).toContain('Couldn’t save')
      expect(button('Remove Copy')).toBeTruthy()
      if (mode !== 'same') expect(button('Remove Spotlight')).toBeTruthy()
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
  expect(menu.queryByText(/Couldn’t load/)).toBeNull()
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
    expect(!!screen.queryByRole('button', { name: /Couldn’t load/ })).toBe(
      mode === 'first get fails',
    )
    expect(!!screen.queryByRole('button', { name: 'Remove Spotlight' })).toBe(
      mode !== 'first get fails',
    )
  },
)

it('keeps edits for an older computer on this device and lets a new host list replace them', async () => {
  const request = mockShortcutHost()
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  const legacy = mount({}, { hostPlatform: 'darwin' })
  await editList()
  await click('Copy')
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
    const controls = ['Reorder Copy', 'Remove Copy', 'Paste', 'Add']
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
    expect(button('Remove Spotlight')).toBeTruthy()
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
    await click(menu.getByText(/Couldn’t load/))
    await click(menu.getByText('Manage shortcuts…'))
    request.mockRejectedValueOnce(new Error('Unavailable'))
    if (!canRefresh) request.mockRejectedValueOnce(new Error('Read unavailable'))
    await click('Copy')
    if (canRefresh) {
      expect(screen.getByRole('alert').textContent).toContain('Couldn’t save. Try again.')
      expect(screen.queryByRole('button', { name: /Couldn’t load/ })).toBeNull()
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
  expect(dialog.queryByRole('button', { name: /Remove |Add|^Undo$/ })).toBeNull()
  await click(dialog.getByRole('button', { name: /Couldn’t load.*Try again/ }))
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
    if (push) expect(button('Remove Spotlight')).toBeTruthy()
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
  await click((await shortcutMenu()).getByText('Manage shortcuts…'))
}

it('blocks unreliable Ctrl chords in the old Mac menu and warns in the editor', async () => {
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  mockShortcutHost({
    mac: [
      { id: 'u-12345679', name: 'Input source', key: { code: 'Space', modifiers: ['ctrl'] } },
      { id: 'copy', hand: true },
      { id: 'u-12345678', name: 'Close window', key: { code: 'KeyW', modifiers: ['ctrl'] } },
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
  await click(menu.getByText('Manage shortcuts…'))
  fireEvent.click(button('Add'))
  await click('Pick manually')
  await click('Control')
  await click('Other')
  await click('Space')
  expect(screen.getByText(/older version.*⌃/i)).toBeTruthy()
  expect(send).not.toHaveBeenCalled()
  patch({ capabilities: ['input.literal'] })
  expect(screen.queryByText(/older version.*⌃/i)).toBeNull()
  await click('Cancel')
  await click('Close')
  await click((await shortcutMenu()).getByText('Input source'))
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'studio',
    { code: 'Space', modifiers: ['ctrl'] },
    'mac',
  )
})

it('waits for the current canvas and disables sending on permission loss even after a frame', async () => {
  mockShortcutHost(macFile('copy').remoteDesktop.shortcuts)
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
  patch({ notice: null, activeDisplayIndex: 1, shortcutFrame: false })
  expect(copy.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(copy)
  expect(send).not.toHaveBeenCalled()
  drawCurrentCanvas()
  patch({ shortcutFrame: true })
  await click(copy)
  expect(send).toHaveBeenCalledTimes(1)
})

it('announces the recording, blocks a partial replacement and restores the previous chord on cancel', async () => {
  const request = mockShortcutHost({})
  const send = vi.spyOn(sessions, 'sendRemoteDesktopShortcut').mockReturnValue(undefined)
  mount({}, { hostPlatform: 'darwin' })
  drawCurrentCanvas()
  await editList()
  fireEvent.click(button('Add'))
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
    expect(button('Save').hasAttribute('disabled')).toBe(true)
    fireEvent.click(button('Save'))
    expect(send).not.toHaveBeenCalled()
    expect(request.mock.calls.some(([, method]) => method === 'settings.update')).toBe(false)
    if (cancel === 'blur') fireEvent.blur(record)
    else fireEvent.keyDown(record, { key: 'Escape', code: 'Escape' })
    expect(record.getAttribute('aria-pressed')).toBe('false')
    expect(description()).toContain('Recorded Command + W')
    expect(record.textContent).toContain('⌘W')
    expect(button('Save').hasAttribute('disabled')).toBe(false)
  }
  fireEvent.click(record)
  fireEvent.keyDown(record, { key: 'k', code: 'KeyK', shiftKey: true, metaKey: true })
  expect(description()).toContain('Shift + Command + K')
  expect(button('Save').hasAttribute('disabled')).toBe(false)
  fireEvent.click(record)
  expect(button('Save').hasAttribute('disabled')).toBe(true)
  await click('Cancel')
  await click('Close')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(send).not.toHaveBeenCalled()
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
    part.remoteDesktop!.shortcuts = { mac: [{ id: 'copy', hand: true }] }
    const primary = client === 'desktop' ? undefined : mockWeb(part)
    const request = primary?.request ?? mockShortcutHost(part.remoteDesktop!.shortcuts)
    mount({}, { hostPlatform: 'darwin', hostId: primary ? null : 'studio' })
    await editList()
    await click('Close')
    const read = Promise.withResolvers<RemoteDesktopShortcuts>()
    if (primary) primary.getShortcuts.mockReturnValue(read.promise)
    else request.mockReturnValueOnce(read.promise).mockResolvedValue(macFile('copy', 'save'))
    const menu = await shortcutMenu()
    const edit = menu.getByText('Manage shortcuts…')
    expect(edit.getAttribute('aria-disabled')).toBe('true')
    expect(menu.queryByText('Copy')).toBeNull()
    const fresh: RemoteDesktopShortcuts = {
      mac: [
        { id: 'copy', hand: true },
        { id: 'save', hand: true },
      ],
    }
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
      await click(menu.getByText(/Couldn’t load/))
      await click(edit)
    }
    await click('Undo')
    expect(writes(request)).toEqual([['copy', 'save', 'undo']])
  },
)

function macFile<T extends string>(...ids: T[]) {
  return { remoteDesktop: { shortcuts: { mac: ids.map((id) => ({ id, hand: true as const })) } } }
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

it('follows shortcuts changed elsewhere in an open window without losing what is being typed', async () => {
  const list = (...ids: string[]) => macFile(...ids).remoteDesktop.shortcuts
  standalone.shortcuts.mockResolvedValue(list('copy'))
  mountScreen()
  await editList()
  const change = async () => {
    await act(async () => standalone.changed.forEach((listener) => listener()))
    await settle()
  }
  standalone.shortcuts.mockResolvedValue(list('copy', 'save'))
  await change()
  expect(button('Remove Save')).toBeTruthy()
  await click('Add')
  const name = screen.getByRole('textbox')
  fireEvent.change(name, { target: { value: 'Mine' } })
  standalone.shortcuts.mockResolvedValue(list('undo'))
  await change()
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Mine')
  await click('Cancel')
  expect(button('Remove Undo')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Remove Save' })).toBeNull()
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
  await click('Copy')
  await click('Remove Copy')
  standalone.shortcutAccount.mockResolvedValue('other')
  await focusScreen()
  expect(screen.queryByRole('dialog')).toBeNull()
  await editList()
  expect(button('Copy')).toBeTruthy()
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
    standalone.shortcuts.mockResolvedValue({ mac: [{ id: 'copy', hand: true }] })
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
    await act(async () => read.resolve({ mac: [{ id: 'copy', hand: true }] }))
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
    const edit = menu.getByText('Manage shortcuts…')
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
  standalone.shortcuts.mockResolvedValue({ mac: [{ id: 'copy', hand: true }] })
  mountScreen()
  await editList()
  standalone.shortcuts
    .mockResolvedValueOnce({
      mac: [
        { id: 'copy', hand: true },
        { id: 'save', hand: true },
      ],
    })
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
  expect(button('Remove Spotlight')).toBeTruthy()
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
    expect(button('Remove Spotlight')).toBeTruthy()
    expect(!!screen.queryByRole('button', { name: 'Remove Undo' })).toBe(!failed)
    if (failed) expect(screen.getByRole('alert').textContent).toContain('Couldn’t save')
    else expect(screen.queryByRole('alert')).toBeNull()
  },
)

it('refreshes a standalone editor and applies the change to a fresh list before saving', async () => {
  let saved: { id: string; hand?: boolean }[] = [{ id: 'copy', hand: true }]
  standalone.shortcuts.mockImplementation(async (items?: { id: string }[]) => {
    if (items) saved = items
    return { mac: saved }
  })
  mountScreen()
  const menu = await shortcutMenu()
  expect(menu.getByText('Copy')).toBeTruthy()
  saved = [...saved, { id: 'save', hand: true }]
  await click(menu.getByText('Manage shortcuts…'))
  expect(button('Remove Save')).toBeTruthy()
  saved = [...saved, { id: 'paste', hand: true }]
  await focusScreen()
  expect(button('Remove Paste')).toBeTruthy()
  saved = [...saved, { id: 'screenshot', hand: true }]
  await click('Undo')
  expect(saved.map((item) => item.id)).toEqual(['copy', 'save', 'paste', 'screenshot', 'undo'])
  expect(button('Remove Capture a selection')).toBeTruthy()
  saved = saved.filter((item) => item.id !== 'save')
  fireEvent.keyDown(button('Reorder Undo'), { key: 'ArrowUp', altKey: true })
  await settle()
  expect(saved.map((item) => item.id)).toEqual(['copy', 'paste', 'undo', 'screenshot'])
  saved = [{ id: 'selectAll', hand: true }, ...saved]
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
  expect(!!screen.queryByRole('button', { name: 'Remove Spotlight' })).toBe(true)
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
  fireEvent.click(button('Add'))
  fireEvent.keyDown(button('Record shortcut'), { code: 'KeyK', key: 'k', metaKey: true })
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Switch safely' } })
  fireEvent.click(button('Save'))
  await click('Cancel')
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
  fireEvent.keyDown(button('Display 1'), { key: 'ArrowDown' })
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
  await click('Add')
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
    expect(button('Record shortcut').getAttribute('aria-pressed')).toBe('false')
    expect(button('Save').hasAttribute('disabled')).toBe(!enabled)
  }
  check(true)
  return check
}

async function resumeCustom() {
  await click('Add')
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Commit')
  expect(button('Record shortcut').textContent).toBe('⇧⌘K')
  expect(button('Record shortcut').getAttribute('aria-pressed')).toBe('false')
  expect(button('Save').hasAttribute('disabled')).toBe(false)
}

it.each(['idle', 'reading', 'read failed'])(
  'keeps the custom shortcut after Cancel while %s',
  async (mode) => {
    const { request } = await editMac('copy')
    await startCustom()
    const gate = Promise.withResolvers<object>()
    if (mode !== 'idle') {
      request.mockReturnValueOnce(gate.promise)
      await focusScreen()
      if (mode === 'read failed') await act(async () => gate.reject(new Error('Offline')))
      expect(button('Save').hasAttribute('disabled')).toBe(true)
    }
    await click('Cancel')
    if (mode === 'reading') await act(async () => gate.resolve(macFile('copy')))
    if (mode === 'read failed') await click(button(/Couldn’t load/))
    await resumeCustom()
    expect(writes(request)).toEqual([])
  },
)

it('keeps the custom shortcut after Cancel to make room in a full list and adds it once', async () => {
  const rows = Array.from({ length: 37 }, (_, i) => ({
    id: 'u-' + String(i).padStart(8, '0'),
    key: { code: 'F' + ((i % 24) + 1), modifiers: [i < 24 ? 'shift' : 'alt'] },
  }))
  const mac = [{ id: 'copy', hand: true }, ...rows]
  const request = mockShortcutHost({ mac })
  mount({}, { hostPlatform: 'darwin' })
  await editList()
  await startCustom()
  const full = [...mac, { id: 'u-99999999', key: { code: 'KeyZ', modifiers: ['alt'] } }]
  request.mockResolvedValueOnce({ remoteDesktop: { shortcuts: { mac: full } } })
  publishShortcuts(full.map(({ id }) => id))
  await settle()
  expect(button('Save').hasAttribute('disabled')).toBe(true)
  await click('Cancel')
  expect(button('Add').hasAttribute('disabled')).toBe(true)
  request.mockImplementation(async (_host, _method, params) => params.patch)
  await click(button(/Copy.*⌘C/))
  await click('Delete')
  const kept = full.map(({ id }) => id)
  expect(writes(request)).toEqual([kept])
  await resumeCustom()
  await click('Save')
  expect(writes(request)).toEqual([kept, [...kept, expect.stringMatching(/^u-/)]])
  expect(button('Commit')).toBeTruthy()
  await click(button(/Commit.*⇧⌘K/))
  await click('Delete')
  await click('Add')
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('')
  expect(button('Save').hasAttribute('disabled')).toBe(true)
})

it('keeps the custom shortcut after a refused addition without resubmitting it', async () => {
  const { request } = await editMac('copy')
  await startCustom()
  request.mockRejectedValueOnce(new Error('Rejected'))
  await click('Save')
  expect(screen.getByRole('alert')).toBeTruthy()
  await click('Cancel')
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
  if (!idle) fireEvent.click(button('Save'))
  if (mode.endsWith('retry')) {
    await act(async () => gate.reject(new Error('Read failed')))
    check(false)
    await click(button(/Couldn’t load/))
  } else {
    const result = mode.endsWith('push') ? macFile('copy', 'search') : current
    await act(async () => gate.resolve(separate ? result.remoteDesktop.shortcuts : result))
  }
  await settle()
  check(true)
  expect(separate ? request.mock.calls.filter(([items]) => items) : writes(request)).toEqual([])
  if (mode.endsWith('push')) {
    await click('Save')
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
    else {
      await click('Cancel')
      await click('Close')
    }
    await act(async () => gate.resolve(macFile('copy')))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(writes(request)).toHaveLength(0)
    if (change === 'close' || change === 'account') {
      await editList()
      await click('Add')
      expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('')
      expect(button('Save').hasAttribute('disabled')).toBe(true)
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
  expect(button('Remove Spotlight')).toBeTruthy()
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
    await click('Save')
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
    if (!success) await click('Cancel')
    expect(button('Remove Copy')).toBeTruthy()
  },
)

it.each(['edit account', 'edit list', 'focus account', 'focus list', 'save account', 'save list'])(
  'keeps a retry in the standalone editor on a failed %s read',
  async (action) => {
    standalone.shortcuts.mockResolvedValue(macFile('copy').remoteDesktop.shortcuts)
    mountScreen()
    const menu = await shortcutMenu()
    const edit = menu.getByText('Manage shortcuts…')
    if (!action.startsWith('edit')) await click(edit)
    const source = action.endsWith('account') ? standalone.shortcutAccount : standalone.shortcuts
    source.mockRejectedValueOnce(new Error('Offline'))
    if (action.startsWith('save')) source.mockRejectedValueOnce(new Error('Still offline'))
    if (action.startsWith('focus')) await focusScreen()
    else await click(action.startsWith('edit') ? edit : 'Remove Copy')
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByText('Copy')).toBeNull()
    expect(standalone.shortcuts.mock.calls.every(([items]) => items === undefined)).toBe(true)
    await click(dialog.getByRole('button', { name: /Couldn’t load.*Try again/ }))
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

it.each(['toolbar', 'More'])(
  'leaves quality unchecked until Auto is chosen via %s',
  async (where) => {
    const pick = vi.spyOn(sessions, 'changeRemoteDesktopQuality').mockResolvedValue()
    mount()
    const trigger = button('Quality')
    expect(trigger.textContent).toBe('Quality')
    const menu = async () => {
      if (where === 'More') return within(await narrow())
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      await settle()
      return within(screen.getByRole('menu'))
    }
    const items = await menu()
    for (const name of ['Auto', 'Smooth', 'Crisp', 'Native'])
      expect(items.getByRole('menuitemradio', { name, checked: false })).toBeTruthy()
    fireEvent.click(items.getByRole('menuitemradio', { name: 'Auto' }))
    expect(pick).toHaveBeenCalledExactlyOnceWith('studio', 'auto')
    patch({ quality: 'auto' })
    await settle()
    expect(trigger.textContent).toBe('Auto')
    expect(button('Quality, Auto')).toBe(trigger)
    fireEvent.click((await menu()).getByRole('menuitemradio', { name: 'Auto', checked: true }))
    expect(pick).toHaveBeenCalledOnce()
  },
)

it('keeps the shortcut permission, quality and displays reachable from More with the keyboard', async () => {
  vi.spyOn(systemKeys, 'useSystemKeys').mockReturnValue(true)
  const select = vi.spyOn(sessions, 'selectRemoteDesktopDisplay').mockResolvedValue()
  const quality = vi.spyOn(sessions, 'changeRemoteDesktopQuality').mockResolvedValue()
  mount({ displays })
  expect(button(/Allow Accessibility/)).toBeTruthy()
  expect(button('Display 1')).toBeTruthy()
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

it.each([false, true])('offers the speaker before preferences load (saved: %s)', async (saved) => {
  const kettu = window.kettu
  const choice = Promise.withResolvers<boolean>()
  const soundPreference = vi.fn((_id: string, value: boolean | null) =>
    value === null ? choice.promise : Promise.resolve(value),
  )
  const listen = vi.fn()
  const close = vi.fn(async () => {})
  const resume = vi.fn(async () => {})
  const name = 'Listen to the remote computer'
  vi.stubGlobal(
    'AudioDecoder',
    class {
      static async isConfigSupported() {
        return { supported: true }
      }
    },
  )
  vi.stubGlobal('Worker', class {})
  vi.stubGlobal('AudioWorkletNode', class {})
  vi.stubGlobal(
    'AudioContext',
    class {
      resume = resume
      close = close
      audioWorklet = { addModule: () => new Promise<void>(() => {}) }
    },
  )
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, key) =>
        key === 'remoteDesktop' ? { soundPreference } : Reflect.get(target, key),
    }),
  })
  try {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const visibility = vi.spyOn(sessions, 'setRemoteDesktopDocumentHidden')
    mount({ mode: 'view', ownLane: true, capabilities: [] })
    expect(visibility).toHaveBeenCalledWith('studio', true, expect.any(Object))
    await settle()
    expect(screen.queryByRole('button', { name })).toBeNull()
    patch({ ownLane: false, capabilities: ['audio.listen'] })
    await settle()
    expect(screen.queryByRole('button', { name })).toBeNull()
    patch({ ownLane: true })
    await settle()
    const loading = 'Reading audio settings'
    expect(button(loading).getAttribute('aria-pressed')).toBe('false')
    expect(soundPreference).not.toHaveBeenCalled()
    const sink = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![2]
    act(() =>
      sink.audio!.attach({ listen, close: vi.fn(), send: vi.fn(), onMessage: () => () => {} }),
    )
    expect(soundPreference).toHaveBeenCalledExactlyOnceWith('studio', null)
    expect(button(loading).getAttribute('aria-pressed')).toBe('false')
    expect(button(loading).hasAttribute('disabled')).toBe(true)
    expect(listen).not.toHaveBeenCalled()
    await act(async () => {
      choice.resolve(saved)
    })
    if (!saved) {
      expect(listen).not.toHaveBeenCalled()
      fireEvent.click(button(name))
    }
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    expect(visibility).toHaveBeenLastCalledWith('studio', true, sink)
    expect(close).not.toHaveBeenCalled()
    expect(resume).toHaveBeenCalledTimes(1)
    expect(listen).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number))
    expect(button('Stop listening').getAttribute('aria-pressed')).toBe('true')
    const menu = within(await narrow())
    const item = menu.getByRole('menuitemcheckbox', { name })
    expect(item.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(item)
    expect(listen.mock.calls).toEqual([[true, expect.any(Number)], [false]])
    expect(close).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(item, { key: 'Escape' })
    await settle()
    fireEvent.click(button(name))
    act(() => sink.audio!.receive({ type: 'audio-error', code: 'audio_failed' }))
    expect(button('Reconnecting audio').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(button('Reconnecting audio'))
    fireEvent.click(button(name))
    act(() => sink.audio!.receive({ type: 'audio-error', code: 'audio_denied' }))
    const error = screen.getByText(/didn’t allow audio capture/)
    const attempts = listen.mock.calls.length
    fireEvent.click(button('Dismiss'))
    expect(error.isConnected).toBe(false)
    expect(listen).toHaveBeenCalledTimes(attempts)
    fireEvent.click(button(name))
    expect(listen).toHaveBeenLastCalledWith(true, expect.any(Number))
  } finally {
    Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
    vi.unstubAllGlobals()
  }
})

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

it('applies current window visibility to the attached standalone canvas', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const visibility = vi.spyOn(sessions, 'setRemoteDesktopDocumentHidden')
  const target = {
    hostId: 'studio',
    hostName: 'Studio',
    mode: 'view',
    quality: 'auto',
    routeKind: null,
  } as const
  render(
    <TooltipProvider>
      <ScreenRoot target={target} />
    </TooltipProvider>,
  )
  const sink = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![2]
  expect(visibility).toHaveBeenCalledWith('studio', true, sink)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  expect(visibility).toHaveBeenLastCalledWith('studio', false, sink)
})

it('disconnects and reconnects in a standalone window without handing the screen back', () => {
  const disconnect = vi.spyOn(sessions, 'disconnectRemoteDesktopSession').mockReturnValue(undefined)
  const reconnect = vi.spyOn(sessions, 'reconnectRemoteDesktopSession').mockReturnValue(undefined)
  store.setState({ byKey: { [key]: createEmptySnapshot(key, 'studio', 'Studio', 'jpeg') } })
  renderScreen()
  patch({ phase: 'connecting' })
  patch({ phase: 'live', viewerId: 'first', hasFirstFrame: true })
  expect(standalone.taken).toHaveBeenCalledOnce()
  act(() => useHostsStore.setState({ status: null }))
  patch({ phase: 'reconnecting', hasFirstFrame: false, heldFrame: true })
  expect(screen.getByRole('status').textContent).toBe('Reconnecting automatically…')
  patch({ phase: 'live', hasFirstFrame: true, heldFrame: false })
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

it('says in Chinese that a standalone window reconnects by itself', () => {
  applyLanguage('zh-CN')
  mount({ phase: 'reconnecting', hasFirstFrame: false }, { reconnectHint: 'automatic' })
  expect(screen.getByRole('status').textContent).toBe('正在自动重连')
})

it('carries a read-only choice across windows without taking control from another device', () => {
  renderScreen({ mode: 'view', watchOnly: 'user', replaces: 'previous' })
  const options = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![3]
  expect(options).toMatchObject({ initialMode: 'view', watchOnly: 'user', replaces: 'previous' })
  expect(options).not.toHaveProperty('takeOver', true)
  patch({ phase: 'live', mode: 'view', viewerId: 'v', watchOnly: 'user' })
  expect(standalone.taken).toHaveBeenLastCalledWith('user', undefined)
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
  expect(screen.getByText('Phone is controlling this computer.')).toBeTruthy()
  expect(screen.getByText('Using JPEG for the picture. Motion may be less smooth.')).toBeTruthy()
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
  vi.spyOn(sessions, 'ownsClipboard').mockReturnValue(true)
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

it.each(['early', 'late'])(
  'keeps consecutive clicks on the same layer with a %s grant',
  async (grant) => {
    const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopReadOnly').mockResolvedValue()
    const { container } = mount({ mode: 'view' })
    renderViewerStyles()
    const canvas = container.querySelector('canvas')!
    const down = vi.fn()
    const up = vi.fn()
    canvas.addEventListener('pointerdown', down)
    canvas.addEventListener('pointerup', up)
    const action = () => container.querySelector<HTMLButtonElement>('.k-rd-tag .k-rd-btn')
    // The DOM test environment has no layout. Supply the screen and button dimensions,
    // hit-testing each press against the current CSS placement and any remaining cover.
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600))
    const hit = (x: number, y: number) => {
      const button = action()
      if (button) {
        const bottom = getComputedStyle(button.closest('.k-rd-tag')!).bottom === '10px'
        const rect = new DOMRect(220, bottom ? 560 : 10, 150, 30)
        button.getBoundingClientRect = () => rect
        if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return button
      }
      const cover = container.querySelector<HTMLElement>('.k-rd-click-guard')
      if (cover) {
        const { left, top, width, height } = cover.style
        if (
          x >= parseFloat(left) &&
          x < parseFloat(left) + parseFloat(width) &&
          y >= parseFloat(top) &&
          y < parseFloat(top) + parseFloat(height)
        )
          return cover
      }
      return canvas
    }
    const click = async (x: number, y: number, detail: number) => {
      const point = { clientX: x, clientY: y, pointerId: 1, button: 0, detail }
      const target = hit(x, y)
      fireEvent.pointerDown(target, point)
      fireEvent.mouseDown(target, point)
      fireEvent.pointerUp(target, point)
      await act(async () => {
        fireEvent.click(target, point)
      })
    }
    await click(275, 25, 1)
    await click(275, 25, 2)
    expect(toggle).not.toHaveBeenCalled()
    expect(hit(275, 575)).toBe(action())
    down.mockClear()
    up.mockClear()
    await click(275, 575, 1)
    if (grant === 'early') patch({ mode: 'control' })
    await click(275, 575, 2)
    if (grant === 'late') patch({ mode: 'control' })
    expect(toggle).toHaveBeenCalledExactlyOnceWith('studio')
    expect(down).not.toHaveBeenCalled()
    expect(up).not.toHaveBeenCalled()
    await click(500, 430, 1)
    expect(down).toHaveBeenCalledOnce()
    expect(up).toHaveBeenCalledOnce()
  },
)

it.each(['before', 'after'])(
  'withdraws the prompt when permission is lost %s the click',
  async (when) => {
    const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopReadOnly').mockResolvedValue()
    const { container } = mount({ mode: 'view' })
    const canvas = container.querySelector('canvas')!
    if (when === 'after') {
      fireEvent.click(canvas)
      const request = button('Request control')
      act(() => request.focus())
      expect(document.activeElement).toBe(request)
    }
    patch({ notice: { code: 'permission_lost', message: '' } })
    const tag = container.querySelector('.k-rd-tag')!
    expect(tag.textContent).toBe('Read-only')
    fireEvent.click(canvas)
    fireEvent.wheel(canvas, { deltaY: 2 })
    fireEvent.keyDown(canvas, { key: 'a' })
    expect(tag.textContent).toBe('Read-only')
    expect(toggle).not.toHaveBeenCalled()
    patch({ notice: null })
    expect(tag.textContent).toBe('Read-only')
    expect(button('Read-only').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(canvas)
    await act(async () => {
      fireEvent.click(button('Request control'))
    })
    expect(toggle).toHaveBeenCalledOnce()
    expect(tag.textContent).toBe('Read-only')
  },
)

it.each(['Enter', ' '])(
  'keeps the focused prompt and supports keyboard reopening with %s',
  async (key) => {
    const toggle = vi.spyOn(sessions, 'toggleRemoteDesktopReadOnly').mockResolvedValue()
    const { container } = mount({ mode: 'view' })
    const status = container.querySelector('.k-rd-tag [role="status"]')
    const activate = (element: HTMLElement) => {
      fireEvent.keyDown(element, { key })
      fireEvent.keyUp(element, { key })
      if (element instanceof HTMLButtonElement) fireEvent.click(element, { detail: 0 })
    }
    vi.useFakeTimers()
    try {
      fireEvent.keyDown(container.querySelector('.k-rd-stage')!, { key: 'a', code: 'KeyA' })
      const action = button('Request control')
      act(() => action.focus())
      act(() => vi.advanceTimersByTime(6000))
      expect(document.activeElement).toBe(action)
      expect(status?.textContent).toBeTruthy()
      expect(action.getAttribute('aria-describedby')).toBe(status?.id)
      const tag = within(container.querySelector<HTMLElement>('.k-rd-tag')!).getByRole('button', {
        name: 'Read-only',
      })
      act(() => tag.focus())
      act(() => vi.advanceTimersByTime(6000))
      expect(status?.textContent).toBe('')
      expect(action.isConnected).toBe(false)
      activate(tag)
      const again = button('Request control')
      act(() => again.focus())
      act(() => vi.advanceTimersByTime(6000))
      await act(async () => {
        activate(document.activeElement as HTMLElement)
      })
      expect(toggle).toHaveBeenCalledExactlyOnceWith('studio')
    } finally {
      vi.useRealTimers()
    }
  },
)

it('names the local control action in the Chinese read-only hint', () => {
  applyLanguage('zh-CN')
  const { container } = mount({ mode: 'view' })
  fireEvent.click(container.querySelector('canvas')!)
  expect(button('在这里操作').getAttribute('aria-describedby')).toBeTruthy()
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
    const options = button('Window options')
    expect(options.getAttribute('aria-label')).toBe(options.title)
    fireEvent.keyDown(options, { key: 'ArrowDown' })
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    const item = screen.getByRole('menuitem', { name: label })
    fireEvent.click(item)
    if (action === 'once') fireEvent.click(item)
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

it.each(['toolbar', 'More menu'])(
  'focuses the screen only when a pointer enables shortcut capture from the %s',
  async (location) => {
    mount()
    const toggle = document.querySelector<HTMLButtonElement>('.k-rd-bar-shortcuts')!
    const stage = document.querySelector('.k-rd-stage')!
    const choose = async (detail: number) => {
      if (location === 'toolbar') await shortcutMenu()
      else {
        const menu = within(await narrow())
        fireEvent.keyDown(menu.getByText(/Capture shortcuts/).closest('[role=menuitem]')!, {
          key: 'ArrowRight',
        })
        await settle()
      }
      const control = screen.getByRole('menuitemcheckbox', { name: 'Capture shortcuts' })
      act(() => control.focus())
      fireEvent.click(control, { detail })
      await settle()
    }
    await choose(0)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(stage.contains(document.activeElement)).toBe(false)

    await choose(1)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(stage.contains(document.activeElement)).toBe(false)

    await choose(1)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    const focused = document.activeElement
    const target = focused?.getAttribute('role') ?? focused?.tagName
    expect(stage.contains(focused), `Focus is on ${target}`).toBe(true)
    expect(focused).toBe(stage.querySelector('.k-rd-ime-sink'))
    expect(screen.queryByRole('menu')).toBeNull()
  },
)

it.each(['Stream diagnostics', 'Privacy screen'])(
  'keeps system and ordinary keys local while %s is open in full screen',
  (name) => {
    flags.privacy = true
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const send = vi.spyOn(sessions, 'sendRemoteDesktopKeyEvent').mockReturnValue(true)
    const release = vi.spyOn(sessions, 'releaseRemoteDesktopInputs')
    const stop = vi.fn()
    const capture = vi.fn<(listener: (event: SystemKeyEvent) => void) => () => void>(() => stop)
    const api = window.kettu.remoteDesktop
    Object.assign(window.kettu, { remoteDesktop: { ...api, systemKeys: { capture } } })
    const { restore } = fullscreenViewer()
    try {
      patch({ privacy: uncovered })
      fireEvent(document, new Event('fullscreenchange'))
      const stage = document.querySelector('.k-rd-stage')!
      const press = () => fireEvent.keyDown(stage, { key: 'a', code: 'KeyA' })
      const tab = {
        type: 'key',
        action: 'down',
        code: 'Tab',
        repeat: false,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      } as const
      const receive = capture.mock.lastCall![0]
      press()
      expect(send).toHaveBeenCalledOnce()
      send.mockClear()
      release.mockClear()
      fireEvent.click(button(name))
      receive(tab)
      press()
      expect(send).not.toHaveBeenCalled()
      expect(stop).toHaveBeenCalledOnce()
      expect(release).toHaveBeenCalledWith('studio')
      if (name === 'Privacy screen') fireEvent.click(button('Cancel'))
      else fireEvent.keyDown(stage, { key: 'Escape', code: 'Escape' })
      expect(send).not.toHaveBeenCalled()
      capture.mock.lastCall![0](tab)
      press()
      expect(send.mock.calls.map((call) => call[2].code)).toEqual(['Tab', 'KeyA'])
    } finally {
      restore()
      Object.assign(window.kettu, { remoteDesktop: api })
    }
  },
)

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
    const moving = button('Window options')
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

it.each(['toolbar', 'more'])(
  'opens another display from the %s without switching the current picture',
  async (where) => {
    const saved = window.kettu
    const send = vi.fn()
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: Object.create(saved, {
        displayWindows: { value: { send, subscribe: () => () => {} } },
      }),
    })
    try {
      const select = vi.spyOn(sessions, 'selectRemoteDesktopDisplay').mockResolvedValue()
      mount({
        ownLane: true,
        capabilities: ['session.controlFrom'],
        displays: ['Built-in Display', 'DELL U2723QE', ''].map((name, index) => ({
          name,
          index,
          id: index,
          width: 1280,
          height: 800,
          scaleFactor: 1,
          primary: !index,
        })),
      })
      const name = document.querySelector('.k-rd-host-name')!
      expect(name.textContent).toBe('Studio')
      expect(button('Display 1').textContent).toBe('Display 1')
      if (where === 'more') {
        await narrow()
        expect(name.textContent).toBe('Studio — Built-in Display')
      } else {
        fireEvent.keyDown(button('Display 1'), { key: 'ArrowDown' })
        await settle()
      }
      const menu = within(screen.getByRole('menu'))
      expect(menu.queryByText('New window')).toBeNull()
      expect(menu.getByText('Display 3')).toBeTruthy()
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      await settle()
      fireEvent.keyDown(button('Window options'), { key: 'ArrowDown' })
      await settle()
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Open two displays in separate windows' }),
      )
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'open',
          target: expect.objectContaining({ hostId: 'studio', displayIndex: 1, mode: 'view' }),
        }),
      )
      expect(select).not.toHaveBeenCalled()
      expect(store.getState().byKey[key]?.activeDisplayIndex).toBe(0)
    } finally {
      Object.defineProperty(window, 'kettu', { configurable: true, value: saved })
    }
  },
)

it.each(['one', 'two', 'old', 'watch', 'busy'])(
  'offers only supported window actions for %s',
  async (kind) => {
    const saved = window.kettu
    const send = vi.fn()
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: Object.create(saved, {
        displayWindows: { value: { send, subscribe: () => () => {} } },
        smallScreen: { value: vi.fn() },
      }),
    })
    try {
      const run = vi.fn()
      mount(
        {
          ownLane: true,
          mode: kind === 'watch' || kind === 'busy' ? 'view' : 'control',
          ...(kind === 'watch' ? { watchOnly: 'user' as const } : {}),
          ...(kind === 'busy'
            ? {
                activeController: {
                  viewerId: 'other',
                  deviceName: 'Other',
                  deviceId: 'other',
                  via: 'direct' as const,
                },
              }
            : {}),
          capabilities: kind === 'old' ? [] : ['session.controlFrom'],
          displays: Array.from({ length: kind === 'one' ? 1 : 2 }, (_, index) => ({
            name: '',
            id: index,
            index,
            width: 1280,
            height: 800,
            scaleFactor: 1,
            primary: !index,
          })),
        },
        {
          move: { label: 'Move out', icon: PictureInPictureExitIcon, run },
          smallWindow: { restore: vi.fn(), close: vi.fn() },
        },
      )
      fireEvent.keyDown(button('Window options'), { key: 'ArrowDown' })
      await settle()
      const items = screen.getAllByRole('menuitem')
      expect(items.map((item) => item.textContent)).toEqual([
        'Move out',
        'Shrink to a small window',
        ...(kind === 'old' || kind === 'one' ? [] : ['Open two displays in separate windows']),
      ])
      if (items.length === 3) {
        fireEvent.click(items[2]!)
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'open',
            target: expect.objectContaining({ mode: 'view', displayIndex: 1 }),
          }),
        )
      }
    } finally {
      Object.defineProperty(window, 'kettu', { configurable: true, value: saved })
    }
  },
)

it('leaves full screen before splitting the main viewer', async () => {
  const saved = window.kettu
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: Object.create(saved, {
      displayWindows: { value: { send: vi.fn(), subscribe: () => () => {} } },
    }),
  })
  const split = vi.fn()
  const { restore } = fullscreenViewer('light', {
    move: { icon: PictureInPictureExitIcon, label: 'Move out', run: vi.fn() },
    split,
  })
  const original = Object.getOwnPropertyDescriptor(document, 'exitFullscreen')
  const gate = Promise.withResolvers<void>()
  const exit = vi.fn(() => gate.promise)
  Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true })
  try {
    patch({
      ownLane: true,
      capabilities: ['session.controlFrom'],
      displays: [0, 1].map((index) => ({
        name: '',
        id: index,
        index,
        width: 1280,
        height: 800,
        scaleFactor: 1,
        primary: !index,
      })),
    })
    fireEvent(document, new Event('fullscreenchange'))
    fireEvent.keyDown(button('Window options'), { key: 'ArrowDown' })
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open two displays in separate windows' }))
    expect(split).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledOnce()
    await act(async () => {
      gate.resolve()
    })
    expect(split).toHaveBeenCalledWith(1)
  } finally {
    gate.resolve()
    if (original) Object.defineProperty(document, 'exitFullscreen', original)
    else Reflect.deleteProperty(document, 'exitFullscreen')
    restore()
    Object.defineProperty(window, 'kettu', { configurable: true, value: saved })
  }
})

it('ellipsizes the small window hint at minimum width', () => {
  renderViewerStyles('../features/remote-desktop/small-screen.css')
  const { container } = render(
    <div className="k-rd-small" style={{ width: 240 }}>
      <footer>Click to enlarge and interact</footer>
    </div>,
  )
  const style = getComputedStyle(container.querySelector('footer')!)
  expect(style.textOverflow).toBe('ellipsis')
  expect(style.overflow).toBe('hidden')
  expect(style.display).toBe('block')
})

it.each(['additional', 'peer'] as const)(
  'tells the user audio is in another window while waiting for handover (%s)',
  async (kind) => {
    const kettu = window.kettu
    const choice = Promise.withResolvers<boolean>()
    const soundPreference = vi.fn((_id: string, value: boolean | null) =>
      value === null ? choice.promise : Promise.resolve(value),
    )
    vi.stubGlobal(
      'AudioDecoder',
      class {
        static async isConfigSupported() {
          return { supported: true }
        }
      },
    )
    vi.stubGlobal('Worker', class {})
    vi.stubGlobal('AudioWorkletNode', class {})
    vi.stubGlobal('AudioContext', class {})
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get: (target, key) =>
          key === 'remoteDesktop' ? { soundPreference } : Reflect.get(target, key),
      }),
    })
    try {
      mount(
        {
          mode: 'view',
          ownLane: true,
          capabilities: ['audio.listen'],
          ...(kind === 'peer' ? { displayPeers: ['first-win'] } : {}),
        },
        kind === 'additional' ? { attach: { additional: true } } : undefined,
      )
      await settle()
      expect(screen.queryByRole('button', { name: 'Reading audio settings' })).toBeNull()
      const waiting = button('Audio is in another window')
      expect(waiting.hasAttribute('disabled')).toBe(true)
      const menu = within(await narrow())
      expect(
        menu.getByRole('menuitemcheckbox', { name: 'Audio is in another window' }),
      ).toBeTruthy()
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      await settle()
      const sink = vi.mocked(sessions.attachRemoteDesktopViewer).mock.lastCall![2]
      act(() =>
        sink.audio!.attach({
          listen: vi.fn(),
          close: vi.fn(),
          send: vi.fn(),
          onMessage: () => () => {},
        }),
      )
      await act(async () => {
        choice.resolve(false)
      })
      expect(button('Listen to the remote computer').hasAttribute('disabled')).toBe(false)
    } finally {
      Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
      vi.unstubAllGlobals()
    }
  },
)

it('stacks shortcut rows into two lines in narrow dialogs while keeping the wide row intact', async () => {
  mockShortcutHost({
    windows: [
      { id: 'taskManager', hand: true },
      { id: 'u-custom01', key: { code: 'KeyK', modifiers: ['ctrl', 'alt'] }, hand: true },
      { id: 'screenshot' },
    ],
  })
  mount({}, { hostPlatform: 'win32' })
  await editList()

  const dialog = screen.getByRole('dialog')
  const list = dialog.querySelector<HTMLElement>('.k-rd-shortcut-list')
  expect(list).not.toBeNull()
  expect(list!.classList.contains('-mx-1')).toBe(true)
  expect(list!.classList.contains('px-1')).toBe(true)

  const handRows = [
    ...within(screen.getByRole('list', { name: 'At hand' })).getAllByRole('listitem'),
  ]
  expect(handRows.length).toBe(2)
  for (const row of handRows) {
    expect(row.classList.contains('k-rd-shortcut-row')).toBe(true)
    expect(row.classList.contains('flex')).toBe(true)
    expect(row.classList.contains('items-center')).toBe(true)
    // Toggle stays first (left), edit middle, drag handle last (right) in DOM/focus order.
    const buttons = [...row.querySelectorAll('button')]
    expect(buttons).toHaveLength(3)
    expect(buttons[1]!.classList.contains('k-rd-shortcut-edit')).toBe(true)
    expect(row.querySelector('.k-rd-shortcut-name')).not.toBeNull()
  }
  expect(handRows[0]!.querySelector('.k-rd-shortcut-symbol')?.textContent).toBe('Ctrl+Shift+Esc')
  // Nameless custom shortcuts keep a single line without an empty second row.
  expect(handRows[1]!.querySelector('.k-rd-shortcut-symbol')).toBeNull()

  const otherRows = [
    ...within(screen.getByRole('list', { name: 'Others' })).getAllByRole('listitem'),
  ]
  const screenshotRow = otherRows.find((row) =>
    row.querySelector('.k-rd-shortcut-symbol')?.textContent?.includes('Win+Shift+S'),
  )
  expect(screenshotRow).toBeTruthy()
  expect(screenshotRow!.querySelectorAll('button')).toHaveLength(2)

  const cssRel = '../features/remote-desktop/shortcut-editor.css'
  const css = readFileSync(new URL(cssRel, import.meta.url), 'utf8')
  expect(css).toMatch(
    /\.k-rd-shortcut-list\s*\{[^}]*container:\s*k-rd-shortcuts\s*\/\s*inline-size/,
  )
  const narrowBlock = css.match(
    /@container\s+k-rd-shortcuts\s*\(max-width:\s*\d+em\)\s*\{([\s\S]*)\}/,
  )
  expect(narrowBlock).not.toBeNull()
  expect(narrowBlock![1]).toMatch(
    /\.k-rd-shortcut-edit:has\(\.k-rd-shortcut-symbol\)\s*\{[^}]*flex-direction:\s*column/,
  )
  expect(narrowBlock![1]).toMatch(/\.k-rd-shortcut-symbol\s*\{[^}]*text-overflow:\s*ellipsis/)
  expect(narrowBlock![1]).not.toMatch(/display:\s*grid/)

  // Clicking the row edit button still opens the edit form.
  fireEvent.click(handRows[0]!.querySelector<HTMLButtonElement>('.k-rd-shortcut-edit')!)
  await settle()
  expect(screen.getByRole('textbox')).toBeTruthy()
})
