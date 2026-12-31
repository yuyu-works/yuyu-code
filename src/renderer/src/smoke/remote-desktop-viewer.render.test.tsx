import type { FileProgress, PageFileCall } from '@shared/remote-desktop-files'
import type {
  RemoteDesktopViewerInbound,
  RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { clipFrame, imageInfo } from '@shared/remote-desktop-clip'
import { readFileSync } from 'node:fs'
import { PictureInPictureExitIcon } from '@hugeicons/core-free-icons'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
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
  taken: vi.fn(),
  failed: vi.fn(),
  giveBack: vi.fn(),
  onAskedBack: () => () => {},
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

const store = sessions.useRemoteDesktopSessionsStore
const initial = store.getState()
const key = sessions.remoteDesktopSessionKey('studio')
type Snapshot = sessions.RemoteDesktopSessionSnapshot
const button = (name: string | RegExp) => screen.getByRole('button', { name })

beforeEach(() => {
  flags.privacy = false
  applyLanguage('en')
  seedStores()
  vi.spyOn(sessions, 'attachRemoteDesktopViewer').mockReturnValue(undefined)
  vi.spyOn(sessions, 'detachRemoteDesktopViewer').mockReturnValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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

it.each(['panel', 'standalone'])(
  'accepts drops only on the negotiated file lane in the %s',
  async (surface) => {
    vi.mocked(sessions.attachRemoteDesktopViewer).mockRestore()
    vi.mocked(sessions.detachRemoteDesktopViewer).mockRestore()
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
    const writeClip = vi.fn(async (_id: string, _bytes: Uint8Array) => {})
    const send = vi.fn()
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
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never)
    try {
      const { container } = render(
        <TooltipProvider>
          {surface === 'panel' ? (
            <RemoteDesktopViewer hostId="studio" name="Studio" routeKind="relay" />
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
            capabilities: ['clipboard.image', 'clipboard.files'],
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
      expect(store.getState().byKey[key]?.hasFirstFrame).toBe(true)
      const stage = container.querySelector('.k-rd-stage')!
      const dataTransfer = { files: [new File(['x'], 'a')], types: ['Files'], dropEffect: 'none' }
      const drop = () => {
        const event = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
        return fireEvent(stage, event)
      }
      const lane = (open: boolean, files: boolean) =>
        act(() => emit({ type: 'clip', viewerId: 'v', open, files }))
      expect(fireEvent.dragOver(stage, { dataTransfer })).toBe(true)
      lane(true, false)
      expect(drop()).toBe(true)
      expect(inspect).not.toHaveBeenCalled()
      lane(true, true)
      expect.soft(fireEvent.dragOver(stage, { dataTransfer })).toBe(false)
      expect(drop()).toBe(false)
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
      cleanup()
      sessions.resetRemoteDesktopSessionsForTest()
      Object.assign(window.kettu, { remoteDesktop: api })
      vi.unstubAllGlobals()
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
    fireEvent.click(container.querySelector('.k-rd-bar-shortcuts')!)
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

it('lets the full-screen toolbar choose shortcut capture for after exit', () => {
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
    fireEvent.click(control)
    expect(control.getAttribute('aria-pressed')).toBe('true')
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    fireEvent(document, new Event('fullscreenchange'))
    expect(tab()).toBe(true)
    fireEvent.click(control)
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
  const { header, restore } = fullscreenViewer()
  vi.useRealTimers()
  try {
    fireEvent.click(header.querySelector('.k-rd-bar-shortcuts')!)
    fireEvent(document, new Event('fullscreenchange'))
    const menu = within(await narrow())
    fireEvent.click(menu.getByText(/Capture shortcuts/))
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
