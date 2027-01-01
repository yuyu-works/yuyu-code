import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  RemoteDesktopControllerInfo,
  RemoteDesktopEvent,
  RemoteDesktopViewerInbound,
} from '@shared/remote-desktop'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ComputerPane from '@renderer/features/computer/computer-pane'
import { RemoteDesktopViewer } from '@renderer/features/remote-desktop/remote-desktop-viewer'
import { SessionLiveDock } from '@renderer/features/session/session-live-dock'
import * as hostApi from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  disconnectRemoteDesktopSession,
  reconnectRemoteDesktopSession,
  resetRemoteDesktopSessionsForTest,
  setRemoteDesktopLastFrame,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import type {
  ScreenHandover,
  ScreenWindowLastFrame,
  ScreenWindowState,
} from '@shared/screen-window'
import { UnsavedGuardHost } from '@renderer/components/unsaved-prompt'
import {
  getUnsavedGuardSnapshot,
  useUnsavedGuard,
  answerUnsavedGuard,
} from '@renderer/stores/unsaved-guard'
import { useViewStore, guardViewChange } from '@renderer/stores/view'
import { useScreenWindowsStore } from '@renderer/stores/screen-window-list'
import {
  initScreenWindows,
  moveScreenOut,
  takeScreenBack,
  resetScreenWindowsForTest,
} from '@renderer/stores/screen-windows'
import { seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

afterEach(async () => {
  if (getUnsavedGuardSnapshot().pending) await act(() => answerUnsavedGuard('cancel'))
  cleanup()
  resetScreenWindowsForTest()
  Object.defineProperty(window, 'kettu', { configurable: true, value: originalApi })
  resetRemoteDesktopSessionsForTest()
  useThreadsStore.setState({ replicas: {} })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const other = { viewerId: 'other', deviceId: 'd', deviceName: 'Other', via: 'direct' as const }
const scout = { sessionId: 'a', agentName: 'Scout' }
const idle = { agentOperator: null, activeController: null }
const pane = (
  <TooltipProvider>
    <ComputerPane panel="running" />
  </TooltipProvider>
)
const desktop = (hostId: string | null, onThumbnail?: (url: string) => void) => (
  <TooltipProvider>
    <RemoteDesktopViewer
      key={hostId}
      hostId={hostId}
      name="Remote"
      routeKind="lan-direct"
      onThumbnail={onThumbnail}
    />
  </TooltipProvider>
)
const page = desktop('host')
function mountPane(
  control: 'agent' | 'you' | 'asks',
  request = vi.fn().mockResolvedValue(idle),
  initial = pane,
) {
  applyLanguage('en')
  seedStores()
  const computer = {
    app: null,
    control: control === 'you' ? ('you' as const) : ('agent' as const),
    ask:
      control === 'asks'
        ? { id: 1, step: 'other' as const, target: null, reason: 'Confirm' }
        : null,
    remoteHost: { hostId: 'host', hostName: 'Remote' },
  }
  let current = computer
  const update = (value: typeof computer, turnStartedAt = 1) => {
    current = value
    useThreadsStore.setState({
      replicas: {
        running: { state: { session: { computer: value, turnStartedAt }, order: [], byId: {} } },
        waiting: { state: { session: { computer: value, turnStartedAt }, order: [], byId: {} } },
      } as never,
    })
  }
  update(computer)
  let emit!: (message: RemoteDesktopViewerInbound) => void
  let rpc: ((event: RemoteDesktopEvent) => void) | undefined
  const send = vi.fn()
  const opens: (string | undefined)[] = []
  const qualities: ScreenHandover['quality'][] = []
  const command = vi.spyOn(hostApi, 'host').mockResolvedValue(undefined)
  resetRemoteDesktopSessionsForTest({
    openBinaryViewer: (_, params) => {
      opens.push(params?.mode)
      qualities.push(params?.quality)
      return {
        send,
        close() {},
        onMessage(listener) {
          emit = listener
          return () => {}
        },
      }
    },
    subscribe: (_, listen) => {
      rpc = listen
      return () => {}
    },
    request,
    idleSuspendMs: 60000,
    supportsWebCodecs: () => false,
  })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 300, height: 150, close() {} }))
  const drawImage = vi.fn()
  const clearRect = vi.fn()
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage, clearRect } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA==')
  const view = render(initial)
  const screen = { viewerId: 'v', displays: [], activeDisplayIndex: 0, width: 300, height: 150 }
  const ready = (
    mode: 'view' | 'control',
    activeController: RemoteDesktopControllerInfo | null = null,
    agentOperator?: typeof scout,
    viewerId = screen.viewerId,
  ) =>
    act(() =>
      emit({
        type: 'control',
        message: {
          type: 'session.ready',
          mode,
          ...screen,
          viewerId,
          activeController,
          agentOperator,
          codec: 'jpeg',
          hardware: false,
        },
      }),
    )
  const change = (
    mode: 'view' | 'control',
    activeController: RemoteDesktopControllerInfo | null = null,
  ) =>
    act(() => {
      const update = { viewerId: 'v', mode, activeController }
      if (rpc) rpc({ type: 'remoteDesktop.modeChanged', ...update })
      else emit({ type: 'control', message: { type: 'mode.changed', ...update } })
    })
  const dock = (hostId = 'host', withPane = false) =>
    view.rerender(
      <TooltipProvider>
        {withPane && <ComputerPane panel="running" />}
        <SessionLiveDock
          sessionId="running"
          agentId="codex"
          hostId={null}
          computerView={{ ...current, remoteHost: { ...computer.remoteHost, hostId } }}
          showSurfaces={false}
          showBackground={false}
          open={false}
          onOpenChange={() => {}}
          error={null}
          onError={() => {}}
        />
      </TooltipProvider>,
    )
  const canvas = () => view.container.querySelector('canvas')!
  let seq = 0
  const live = (timestampUs = 1, announce = true) =>
    act(async () => {
      const packet = {
        kind: 'jpeg' as const,
        displayIndex: 0,
        cursorIncluded: false,
        hardwareEncoded: false,
        seq: ++seq,
        timestampUs,
        width: 300,
        height: 150,
        payload: new Uint8Array([255, 216, 255, 217]),
      }
      if (rpc)
        return rpc({ ...packet, type: 'remoteDesktop.frame', viewerId: 'v', data: packet.payload })
      if (announce) emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
      emit({ type: 'video', packet })
    })
  return {
    view,
    setControl: (control: 'agent' | 'you' | 'asks', turnStartedAt = 1) =>
      act(() =>
        update(
          {
            ...computer,
            control: control === 'asks' ? 'agent' : control,
            ask: control === 'asks' ? { id: 2, step: 'other', target: null, reason: 'Help' } : null,
          },
          turnStartedAt,
        ),
      ),
    input: (allowed = true) => {
      fireEvent.keyDown(canvas(), { code: 'ArrowLeft', key: 'ArrowLeft' })
      const inputs = rpc
        ? request.mock.calls
            .filter(([, method]) => method === 'remoteDesktop.input')
            .map(([, , p]) => p)
        : send.mock.calls.map(([msg]) => msg).filter((m) => m.type === 'input')
      expect(inputs).toMatchObject(allowed ? [{ event: { kind: 'key', code: 'ArrowLeft' } }] : [])
    },
    legacy: (mode: 'view' | 'control' = 'view') => {
      request.mockResolvedValueOnce({
        ...screen,
        mode,
        activeController: mode === 'control' ? myself : null,
        codec: 'jpeg',
      })
      return act(async () => emit({ type: 'fallback-rpc', routeKind: 'lan-direct' }))
    },
    ready,
    change,
    opens,
    qualities,
    command,
    dock,
    request,
    modes: () =>
      send.mock.calls
        .map(([msg]) => msg)
        .filter((msg) => msg.type === 'session.setMode' || msg.type === 'session.takeOver'),
    canvas,
    live,
    lastSeq: () => seq,
    send,
    emit: (message: RemoteDesktopViewerInbound) => emit(message),
    clearRect,
    drawImage,
    getContext,
  }
}

async function takePane(t: ReturnType<typeof mountPane>) {
  await act(async () => fireEvent.click(t.view.getAllByRole('button', { name: 'Take over' })[0]!))
  t.setControl('you')
}

function clickDockTakeover(t: ReturnType<typeof mountPane>) {
  const button = t.view
    .getAllByRole('button', { name: 'Take over' })
    .find((b) => b.closest('.ks-tray__section'))!
  fireEvent.click(button)
}

function clickCanvas(canvas: HTMLCanvasElement) {
  canvas.setPointerCapture = vi.fn()
  canvas.releasePointerCapture = vi.fn()
  const point = { button: 0, pointerId: 1, clientX: 25, clientY: 10 }
  fireEvent.pointerDown(canvas, point)
  fireEvent.mouseDown(canvas, { ...point, detail: 1 })
  fireEvent.pointerUp(canvas, point)
}

function pageInput(t: ReturnType<typeof mountPane>) {
  clickCanvas(t.canvas())
  fireEvent.keyDown(t.view.container.querySelector('.k-rd-stage')!, {
    key: 'ArrowLeft',
    code: 'ArrowLeft',
  })
}

async function controlledPane(ask: boolean) {
  const t = mountPane(ask ? 'asks' : 'agent')
  if (ask) {
    expect(t.opens).toEqual(['control'])
    t.ready('control', myself)
  } else {
    t.ready('view')
    await t.live()
    await takePane(t)
    expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
    t.send.mockClear()
    t.change('control', myself)
  }
  await t.live()
  return t
}

it('moves the Computer pointer and thumbnail to the new canvas after retry', async () => {
  const { view, canvas, live, emit, drawImage, getContext } = mountPane('asks')
  const old = canvas()
  await live()
  expect(old.style.cursor).toBe('default')
  act(() => emit({ type: 'error', error: { code: 'unavailable', message: 'Disconnected' } }))
  expect(old.isConnected).toBe(false)
  fireEvent.click(view.getByText('Try again'))
  const current = canvas()
  expect(current).not.toBe(old)
  await live()
  act(() =>
    emit({
      type: 'control',
      message: { type: 'cursor.state', x: 0.5, y: 0.5, shape: 'pointingHand', visible: true },
    }),
  )
  expect(current.style.cursor).toBe('pointer')
  expect(old.style.cursor).toBe('')
  expect(getContext.mock.contexts).toContain(current)
  view.unmount()
  expect(drawImage.mock.calls.at(-1)?.[0]).toBe(current)
})

it('clears the Computer canvas immediately and keeps its lock cover until a fresh draw', async () => {
  const t = await controlledPane(true)
  const canvas = t.canvas()
  const cover = () => t.view.container.querySelector('.k-rd-overlay[data-locked]')
  expect(t.drawImage).toHaveBeenCalledOnce()
  act(() => {
    t.emit({
      type: 'control',
      message: { type: 'notice', code: 'screen_locked', message: '', afterSeq: 1 },
    })
    expect(t.clearRect).toHaveBeenCalledWith(0, 0, canvas.width, canvas.height)
    expect(t.getContext.mock.contexts.at(-1)).toBe(canvas)
  })
  expect(cover()?.textContent).toContain('The other computer is locked')
  expect(cover()?.textContent).toContain('Waiting for the lock screen')
  expect(cover()?.textContent).not.toContain('Unlock it at the computer itself')
  expect(t.view.queryByText(/Connecting live view/)).toBeNull()
  act(() =>
    t.emit({ type: 'control', message: { type: 'notice', code: 'screen_unlocked', message: '' } }),
  )
  expect(cover()).not.toBeNull()
  await t.live(1_000_000)
  expect(t.drawImage).toHaveBeenCalledTimes(2)
  expect(cover()).toBeNull()
})

it.each(['current', 'locked', 'unlocked', 'replaced'])(
  'rechecks the Computer preview when its image loads (%s)',
  async (state) => {
    const t = await controlledPane(true)
    t.view.rerender(<></>)
    const preview = { onload: null as (() => void) | null, naturalWidth: 300, naturalHeight: 150 }
    vi.stubGlobal('Image', function Image() {
      return preview
    })
    t.view.rerender(pane)
    expect(preview.onload).toBeTypeOf('function')
    t.drawImage.mockClear()
    act(() => {
      const notice = (code: 'screen_locked' | 'screen_unlocked') =>
        t.emit({
          type: 'control',
          message: {
            type: 'notice',
            code,
            message: '',
            afterSeq: code === 'screen_locked' ? 1 : undefined,
          },
        })
      if (state === 'locked' || state === 'unlocked') notice('screen_locked')
      if (state === 'unlocked') notice('screen_unlocked')
      if (state === 'replaced')
        setRemoteDesktopLastFrame('host', 'Remote', 'data:image/jpeg;base64,AQ==')
      preview.onload!()
    })
    expect(t.drawImage).toHaveBeenCalledTimes(state === 'current' ? 1 : 0)
  },
)

it('keeps a grant behind the first frame on the new page canvas', async () => {
  const t = mountPane('agent')
  t.ready('view')
  await t.live()
  const old = t.canvas()
  t.view.rerender(<></>)
  await act(async () => t.view.rerender(page))
  expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
  t.change('control', myself)
  const canvas = t.canvas()
  expect(canvas).not.toBe(old)
  expect(t.view.container.querySelector('.k-rd-poster')).toBeTruthy()
  const attempt = () => {
    pageInput(t)
    fireEvent.paste(t.view.container.querySelector('.k-rd-ime-sink')!, {
      clipboardData: { getData: () => 'pasted' },
    })
  }
  const inputs = () =>
    t.send.mock.calls.flatMap(([m]) => (m.type === 'input' ? [m.event.kind] : []))
  await act(async () => attempt())
  expect(inputs()).toEqual([])
  await t.live()
  await act(async () => attempt())
  expect(inputs()).toEqual(['mouseButton', 'mouseButton', 'key', 'text'])
})

it('replaces the watched pointer with the native one only on a grant after leaving the pane', async () => {
  const { view, canvas, live, send, emit, ready } = mountPane('agent')
  ready('view')
  await live()
  await act(async () => view.rerender(page))
  expect(send.mock.calls.filter(([msg]) => msg.type === 'session.setMode')).toEqual([
    [{ type: 'session.setMode', mode: 'control' }],
  ])
  await live()
  const move = (x: number) =>
    act(() =>
      emit({
        type: 'control',
        message: { type: 'cursor.state', x, y: 0.5, shape: 'pointingHand', visible: true },
      }),
    )
  move(0.5)
  const overlay = () => view.container.querySelector<HTMLElement>('.k-rd-cursor')
  expect(overlay()?.style.transform).toContain('translate(50%, 50%)')
  move(0.75)
  expect(overlay()?.style.transform).toContain('translate(75%, 50%)')
  expect(canvas().style.cursor).toBe('')
  act(() =>
    emit({
      type: 'control',
      message: { type: 'mode.changed', mode: 'control', viewerId: 'v', activeController: null },
    }),
  )
  expect(overlay()).toBeNull()
  expect(canvas().style.cursor).toBe('pointer')
})

it.each(['you', 'asks'] as const)(
  'keeps a demoted %s pane watching across remount, retry and expiry',
  async (kind) => {
    vi.useFakeTimers()
    try {
      const t = await controlledPane(kind === 'asks')
      const activeController = kind === 'asks' ? other : null
      t.change('view', activeController)
      t.request.mockResolvedValue({ ...idle, activeController })
      t.view.rerender(<></>)
      t.view.rerender(pane)
      expect.soft(t.modes()).toEqual([])
      await act(async () => t.view.rerender(page))
      t.view.rerender(pane)
      expect.soft(t.modes()).toEqual([])
      act(() => t.emit({ type: 'error', error: { code: 'unavailable', message: 'Lost' } }))
      fireEvent.click(t.view.getByText('Try again'))
      expect.soft(t.opens.at(-1)).toBe('view')
      t.ready('view')
      await t.live()
      t.view.rerender(<></>)
      act(() => vi.advanceTimersByTime(60001))
      t.view.rerender(pane)
      expect(t.opens.at(-1)).toBe('view')
      t.ready('view')
      await t.live()
      expect(t.modes()).toEqual([])
      t.change('view', other)
      t.setControl('agent')
      await act(async () => {
        fireEvent.click(t.view.getAllByRole('button', { name: 'Take over' })[0]!)
      })
      expect(t.modes()).toEqual([{ type: 'session.takeOver' }])
    } finally {
      vi.useRealTimers()
    }
  },
)

it('does not repeat a pane request on a busy reply or a later release', async () => {
  const t = mountPane('you')
  t.ready('view')
  await t.live()
  t.change('view', other)
  t.change('view')
  await t.live()
  expect(t.modes()).toEqual([])
})

it.each(['start', 'finish', 'failure', 'leave', 'retry', 'late', 'released'] as const)(
  'checks current occupancy at pane handoff: %s',
  async (scenario) => {
    const request = vi.fn().mockResolvedValue(idle)
    let resolve!: (value: typeof idle) => void
    const delayed = new Promise<typeof idle>((done) => {
      resolve = done
    })
    const busy = { ...idle, agentOperator: scout }
    if (scenario === 'late') request.mockReturnValueOnce(delayed)
    else request.mockResolvedValueOnce(scenario === 'finish' ? busy : idle)
    const t = mountPane('agent', request)
    t.ready('view')
    await t.live()
    expect(t.modes()).toEqual([])
    if (scenario === 'failure') request.mockRejectedValueOnce(new Error('offline'))
    else if (scenario === 'leave' || scenario === 'retry' || scenario === 'released')
      request.mockReturnValueOnce(delayed)
    else request.mockResolvedValueOnce(scenario === 'finish' ? idle : busy)
    t.view.rerender(page)
    if (scenario === 'leave') t.view.rerender(<></>)
    if (scenario === 'released') {
      t.change('view', other)
      t.change('view')
    }
    if (scenario === 'retry')
      act(() => reconnectRemoteDesktopSession('host', 'Remote', { initialMode: 'view' }))
    await act(async () => {
      resolve(idle)
    })
    expect(t.modes()).toEqual(
      scenario === 'finish' ? [{ type: 'session.setMode', mode: 'control' }] : [],
    )
    if (scenario === 'start' || scenario === 'late')
      expect(t.view.getByText(/Scout is using Computer Use/)).toBeTruthy()
    if (scenario === 'finish') expect(t.view.queryByText(/Scout is using Computer Use/)).toBeNull()
  },
)

it.each([
  'Hand back',
  'Done',
  'failed',
  'timeout',
  'consumed',
  'different host',
  'new connection',
  'new line',
  'pane',
] as const)('distinguishes local hand-back from owner demotion: %s', async (scenario) => {
  vi.useFakeTimers()
  try {
    const t = await controlledPane(scenario === 'Done')
    if (scenario !== 'pane') t.dock(scenario === 'different host' ? 'other' : 'host')
    if (scenario === 'failed') t.command.mockRejectedValueOnce(new Error('failed'))
    await act(async () => {
      fireEvent.click(
        t.view.getAllByRole('button', { name: scenario === 'Done' ? 'Done' : 'Hand back' })[0]!,
      )
    })
    expect(t.command).toHaveBeenCalledWith('computer.handBack', { sessionId: 'running' })
    if (scenario === 'timeout') act(() => vi.advanceTimersByTime(15000))
    if (scenario === 'new line')
      act(() =>
        t.emit({ type: 'phase', phase: 'live', routeKind: 'direct', viewerId: 'replacement' }),
      )
    if (scenario === 'new connection') {
      t.view.rerender(pane)
      act(() => reconnectRemoteDesktopSession('host', 'Remote', { initialMode: 'control' }))
      t.ready('control')
      await t.live()
    }
    t.change('view')
    if (scenario === 'pane') expect(t.modes()).toEqual([])
    if (scenario === 'Done') t.change('view', { ...other, callerKind: 'agent' })
    if (scenario === 'consumed') {
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBeUndefined()
      t.change('control')
      t.change('view')
    }
    const local = ['Hand back', 'Done', 'pane'].includes(scenario)
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe(
      local ? undefined : 'owner',
    )
    t.view.rerender(<></>)
    disconnectRemoteDesktopSession('host')
    t.view.rerender(page)
    expect(t.opens.at(-1)).toBe(local ? 'control' : 'view')
  } finally {
    vi.useRealTimers()
  }
})

it('keeps the last point in a batch that changes the watched shape', async () => {
  const t = mountPane('agent')
  t.ready('view')
  await t.live()
  t.view.rerender(page)
  await t.live()
  const move = (x: number, shape: 'arrow' | 'pointingHand') =>
    t.emit({ type: 'control', message: { type: 'cursor.state', x, y: 0.5, visible: true, shape } })
  act(() => move(0.1, 'arrow'))
  act(() => {
    move(0.4, 'pointingHand')
    move(0.8, 'pointingHand')
  })
  expect(t.view.container.querySelector<HTMLElement>('.k-rd-cursor')?.style.transform).toContain(
    'translate(80%, 50%)',
  )
})

it.each(['no click', 'owner release', 'failure', 'next turn', 'wrong host'] as const)(
  'does not infer local takeover from the session label: %s',
  async (reason) => {
    const t = mountPane('agent')
    t.dock('host', true)
    if (reason === 'owner release') t.ready('view', agentHolder, ownAgent)
    else t.ready('view')
    await t.live()
    if (reason === 'owner release') t.change('view')
    if (reason === 'failure' || reason === 'next turn' || reason === 'wrong host') {
      if (reason === 'failure') t.command.mockRejectedValueOnce(new Error('failed'))
      if (reason === 'wrong host') t.dock('other', true)
      await act(async () => clickDockTakeover(t))
    }
    t.setControl('you', reason === 'next turn' ? 2 : 1)
    await t.live()
    t.view.rerender(<></>)
    t.view.rerender(pane)
    await t.live()
    fireEvent.keyDown(t.canvas(), { code: 'ArrowLeft', key: 'ArrowLeft' })
    expect(t.send.mock.calls.filter(([m]) => m.type === 'input')).toEqual([])
    expect(t.modes()).toEqual([])
    act(() => t.emit({ type: 'error', error: { code: 'unavailable', message: 'Lost' } }))
    fireEvent.click(t.view.getByText('Try again'))
    expect(t.opens).toEqual(['view', 'view'])
  },
)

const ownAgent = { ...scout, sourceSessionId: 'running' }
const agentHolder = { ...other, viewerId: 'agent', callerKind: 'agent' as const }
const myself = { ...other, viewerId: 'v' }

it.each(['before', 'after', 'stay in pane', 'control again'])(
  'keeps the page read-only for a pane grant: %s',
  async (when) => {
    const t = mountPane('agent', undefined, page)
    t.ready('control', myself)
    await t.live()
    await act(async () => fireEvent.click(t.view.container.querySelector('.k-rd-bar-readonly')!))
    t.change('view')
    t.view.rerender(pane)
    t.change('view', agentHolder)
    await t.live()
    t.send.mockClear()
    await takePane(t)
    t.change('view')
    if (when === 'stay in pane') {
      t.view.rerender(<></>)
      t.view.rerender(pane)
      await t.live()
      t.change('control', myself)
      t.input()
      expect(t.modes()).toEqual([{ type: 'session.takeOver' }])
      return
    }
    if (when !== 'after') t.change('control', myself)
    t.view.rerender(page)
    await t.live()
    if (when === 'after') t.change('control', myself)
    pageInput(t)
    expect(t.send.mock.calls.filter(([m]) => m.type === 'input')).toEqual([])
    expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
      watchOnly: 'user',
      mode: 'view',
    })
    expect(t.modes()).toEqual([
      { type: 'session.takeOver' },
      { type: 'session.setMode', mode: 'view' },
    ])
    if (when !== 'control again') return
    t.change('view')
    await act(async () => fireEvent.click(t.view.container.querySelector('.k-rd-bar-readonly')!))
    expect(t.modes().at(-1)).toEqual({ type: 'session.setMode', mode: 'control' })
    t.change('control', myself)
    t.view.rerender(pane)
    await t.live()
    t.input()
    clickCanvas(t.canvas())
    const inputs = t.send.mock.calls.flatMap(([m]) => (m.type === 'input' ? [m.event] : []))
    expect(inputs).toMatchObject([
      { kind: 'key', code: 'ArrowLeft' },
      { kind: 'mouseButton', button: 'left', action: 'down' },
      { kind: 'mouseButton', button: 'left', action: 'up' },
    ])
  },
)

it.each(['release', 'ordinary', 'ask', 'minute', 'busy', 'early page', 'late grant'])(
  'checks occupancy only on a fresh page after a silent pane request: %s',
  async (scenario) => {
    vi.useFakeTimers()
    try {
      const t = mountPane('agent')
      const ordinary = scenario === 'ordinary' || scenario === 'ask'
      if (ordinary) t.ready('view')
      else t.ready('view', agentHolder, ownAgent)
      await t.live()
      if (scenario === 'ask') t.setControl('asks')
      else await takePane(t)
      const request = { type: 'session.setMode', mode: 'control' }
      const first = ordinary ? request : { type: 'session.takeOver' }
      expect(t.modes()).toEqual([first])
      t.request.mockClear()
      act(() => vi.advanceTimersByTime(4000))
      if (!ordinary) t.change('view')
      if (scenario === 'release') {
        t.view.rerender(<></>)
        t.view.rerender(pane)
        await t.live()
      }
      act(() =>
        vi.advanceTimersByTime(
          scenario === 'minute' ? 56001 : scenario === 'early page' ? 999 : 2001,
        ),
      )
      expect(t.request).not.toHaveBeenCalled()
      expect(t.modes()).toEqual([first])
      if (scenario === 'late grant') {
        t.change('control', myself)
        t.input()
        return
      }
      const busy = scenario === 'busy'
      if (busy) t.request.mockResolvedValue({ ...idle, activeController: other })
      await act(async () => t.view.rerender(page))
      if (scenario === 'early page') {
        expect(t.request).not.toHaveBeenCalled()
        await t.live()
        t.change('control', myself)
        pageInput(t)
        expect(t.send.mock.calls.filter(([m]) => m.type === 'input')).toHaveLength(3)
        expect(t.modes()).toEqual([first])
        await act(async () =>
          fireEvent.click(t.view.container.querySelector('.k-rd-bar-readonly')!),
        )
        t.change('view')
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe('user')
        return
      }
      expect(t.request).toHaveBeenCalledExactlyOnceWith('host', 'remoteDesktop.status', {})
      expect(t.modes()).toEqual(busy ? [first] : [first, request])
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each(['ordinary', 'release first', 'reply first', 'error first', 'error last', 'stale'])(
  'ends only the rejected RPC pane request: %s',
  async (order) => {
    const t = mountPane('agent')
    await t.legacy()
    await t.live()
    const reply = Promise.withResolvers<unknown>()
    if (order !== 'ordinary') t.change('view', agentHolder)
    t.request.mockReturnValueOnce(reply.promise)
    await takePane(t)
    if (order === 'stale') {
      t.setControl('agent')
      const next = Promise.withResolvers<unknown>()
      t.request.mockReturnValueOnce(next.promise)
      await takePane(t)
      await act(async () => reply.resolve({ ...idle, mode: 'view' }))
      await act(async () => next.resolve({ mode: 'control', activeController: myself }))
      t.input()
      return
    }
    if (order === 'release first' || order === 'error last') t.change('view')
    await act(async () => {
      if (order.startsWith('error')) reply.reject(new Error('Denied'))
      else
        reply.resolve({
          mode: 'view',
          activeController: order === 'reply first' ? agentHolder : null,
        })
    })
    if (order === 'reply first' || order === 'error first') t.change('view')
    t.request
      .mockClear()
      .mockImplementation(async (_, method) =>
        method === 'remoteDesktop.setMode' ? { mode: 'control', activeController: myself } : idle,
      )
    await act(async () => t.view.rerender(page))
    expect(
      t.request.mock.calls.filter(([, m]) => /\.(status|setMode|takeOver)$/.test(m)),
    ).toMatchObject([
      ['host', 'remoteDesktop.status', {}],
      ['host', 'remoteDesktop.setMode', { mode: 'control' }],
    ])
  },
)

it.each(['early', 'late', 'other holder', 'denied'])(
  'handles pane agent release: %s',
  async (when) => {
    const t = mountPane('agent')
    t.ready('view', agentHolder, ownAgent)
    await t.live()
    if (when === 'early') t.change('view')
    await takePane(t)
    if (when !== 'early') t.change('view', when === 'other holder' ? other : null)
    if (when === 'denied') t.change('view')
    t.input(false)
    t.change('control', myself)
    t.input(when === 'early' || when === 'late')
    expect(t.modes()).toEqual([
      when === 'early'
        ? { type: 'session.setMode', mode: 'control' }
        : { type: 'session.takeOver' },
    ])
  },
)

for (const path of ['binary', 'RPC']) {
  const rpc = path === 'RPC'
  const requests = (t: ReturnType<typeof mountPane>) =>
    rpc ? t.request.mock.calls.filter(([, m]) => /\.(setMode|takeOver)$/.test(m)) : t.modes()
  function expectOneRequest(t: ReturnType<typeof mountPane>) {
    if (rpc)
      expect(requests(t)).toMatchObject([['host', 'remoteDesktop.setMode', { mode: 'control' }]])
    else expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
  }

  async function readOnlyPage(user = false) {
    const t = mountPane('agent', undefined, page)
    if (rpc) await t.legacy('control')
    else t.ready('control', myself)
    await t.live()
    if (user) {
      if (rpc) t.request.mockResolvedValueOnce({ ...idle, mode: 'view' })
      await act(async () => fireEvent.click(t.view.container.querySelector('.k-rd-bar-readonly')!))
    }
    t.change('view')
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe(
      user ? 'user' : 'owner',
    )
    t.request.mockClear()
    t.send.mockClear()
    return t
  }

  it.each(['connecting pane', 'live dock'])(
    `requests control after an earlier owner demotion via the ${path} %s`,
    async (source) => {
      vi.useFakeTimers()
      try {
        const t = await readOnlyPage()
        const previous = useRemoteDesktopSessionsStore.getState().byKey.host!.choiceAt!
        act(() => vi.advanceTimersByTime(1))
        const grant = Promise.withResolvers<unknown>()
        if (rpc)
          t.request.mockImplementation(async (_, method) =>
            method === 'remoteDesktop.setMode' ? grant.promise : idle,
          )
        if (source === 'connecting pane') {
          t.view.rerender(<></>)
          act(() => vi.advanceTimersByTime(60001))
          t.view.rerender(pane)
          expect(t.opens).toEqual(['control', 'view'])
          await takePane(t)
          if (rpc) await t.legacy()
          else t.ready('view')
          await t.live()
        } else {
          t.dock('host', true)
          await t.live()
          await act(async () => clickDockTakeover(t))
          t.setControl('you')
        }
        expect(t.command).toHaveBeenCalledExactlyOnceWith('computer.takeOver', {
          sessionId: 'running',
        })
        t.input(false)
        expectOneRequest(t)
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBeUndefined()
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.choiceAt).toBeGreaterThan(
          previous,
        )
        if (rpc) await act(async () => grant.resolve({ mode: 'control', activeController: myself }))
        else t.change('control', myself)
        t.input()
        expect(requests(t)).toHaveLength(1)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it.each([
    'new owner choice',
    'new task',
    'new turn',
    'new holder',
    'busy',
    'failure',
    'user',
    'label only',
  ])(`keeps the ${path} dock from taking control after read-only: %s`, async (scenario) => {
    const t = await readOnlyPage(scenario === 'user')
    t.dock('host', true)
    await t.live()
    if (scenario === 'busy') t.change('view', other)
    const reply = Promise.withResolvers<void>()
    if (scenario !== 'label only') {
      t.command.mockReturnValueOnce(reply.promise)
      clickDockTakeover(t)
      expect(t.command).toHaveBeenCalledWith('computer.takeOver', { sessionId: 'running' })
    }
    if (scenario === 'new owner choice') {
      t.change('control', myself)
      t.change('view')
    }
    if (scenario === 'new task')
      t.view.rerender(
        <TooltipProvider>
          <ComputerPane panel="waiting" />
        </TooltipProvider>,
      )
    if (scenario === 'new turn') {
      t.dock()
      t.setControl('agent', 2)
    }
    if (scenario === 'new holder') t.change('view', other)
    const before = useRemoteDesktopSessionsStore.getState().byKey.host
    await act(async () => {
      if (scenario === 'failure') reply.reject(new Error('failed'))
      else reply.resolve()
    })
    t.setControl('you', scenario === 'new turn' ? 2 : 1)
    if (scenario === 'new turn') {
      t.view.rerender(pane)
      await t.live()
    }
    if (scenario === 'busy' || scenario === 'new holder') t.change('view')
    if (scenario !== 'busy')
      expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
        watchOnly: scenario === 'user' ? 'user' : 'owner',
        choiceAt: before?.choiceAt,
      })
    expect(requests(t)).toEqual([])
    t.input(false)
  })

  it.each([
    ['before', 0],
    ['during', 0],
    ['after', 0],
    ['grant first', 4999],
    ['frame first', 4999],
    ['grant first', 5000],
    ['frame first', 5000],
    ['grant first', 6001],
    ['frame first', 6001],
  ] as const)(
    `keeps the ${path} pane grant across a remount: %s at %i ms`,
    async (when, reopenAt) => {
      vi.useFakeTimers()
      try {
        const t = mountPane('agent')
        const reply = Promise.withResolvers<unknown>()
        if (rpc) await t.legacy()
        else t.ready('view')
        await t.live()
        if (rpc) t.request.mockReturnValueOnce(reply.promise)
        await takePane(t)
        const grant = () =>
          rpc
            ? act(async () => reply.resolve({ mode: 'control', activeController: myself }))
            : t.change('control', myself)
        if (when === 'before') await grant()
        if (reopenAt) act(() => vi.advanceTimersByTime(4000))
        t.view.rerender(<></>)
        if (when === 'during') await grant()
        if (reopenAt) act(() => vi.advanceTimersByTime(reopenAt - 4000))
        t.view.rerender(pane)
        t.input(false)
        if (when === 'frame first') await t.live()
        else if (when === 'after' || when === 'grant first') await grant()
        t.input(false)
        if (when === 'frame first') await grant()
        else await t.live()
        expect(t.opens).toEqual(['view'])
        expectOneRequest(t)
        t.input()
      } finally {
        vi.useRealTimers()
      }
    },
  )
}

it.each(['you first', 'release first', 'asks', 'different agent', 'different device'] as const)(
  'aligns the live pane after the dock handoff: %s',
  async (order) => {
    const t = mountPane('agent')
    t.dock('host', true)
    const operator =
      order === 'different agent' ? { ...ownAgent, sourceSessionId: 'another' } : ownAgent
    t.ready('view', agentHolder, operator)
    await t.live()
    if (order !== 'asks') {
      const button = t.view
        .getAllByRole('button', { name: 'Take over' })
        .find((b) => b.closest('.ks-tray__section'))!
      expect(button.textContent).toContain('Take over')
      fireEvent.click(button)
      expect(t.command).toHaveBeenCalledWith('computer.takeOver', { sessionId: 'running' })
    }
    const holder = order === 'different device' ? other : null
    t.request.mockResolvedValue({ activeController: holder, agentOperator: operator })
    if (order === 'release first') t.change('view')
    else expect(t.modes()).toEqual([])
    t.setControl(order === 'asks' ? 'asks' : 'you')
    if (order !== 'release first') {
      expect(t.modes()).toEqual([])
      t.change('view', holder)
    }
    await act(async () => {})
    if (order.startsWith('different')) {
      expect(t.modes()).toEqual([])
      return
    }
    expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
    t.change('control', myself)
    t.input()
    expect(t.modes()).toHaveLength(1)
  },
)

it.each(['released', 'agent', 'busy', 'offline', 'another task'] as const)(
  'rechecks a paused legacy agent after a real dock takeover: %s',
  async (result) => {
    const t = mountPane('agent')
    t.ready('view', agentHolder, result === 'another task' ? scout : ownAgent)
    await t.live()
    t.dock()
    await act(async () => {
      fireEvent.click(t.view.getByRole('button', { name: 'Take over' }))
    })
    expect(t.command).toHaveBeenCalledWith('computer.takeOver', { sessionId: 'running' })
    t.setControl('you')
    t.request.mockClear()
    if (result === 'offline') t.request.mockRejectedValueOnce(new Error('offline'))
    if (result === 'agent')
      t.request.mockResolvedValue({ agentOperator: ownAgent, activeController: agentHolder })
    if (result === 'busy') t.request.mockResolvedValue({ ...idle, activeController: other })
    // These hosts do not send mode.changed to the paused binary viewer.
    await act(async () => t.view.rerender(pane))
    await t.live()
    expect(t.request).toHaveBeenCalledTimes(result === 'another task' ? 0 : 1)
    if (result !== 'released') {
      if (result === 'busy' || result === 'offline') t.change('view')
      expect(t.modes()).toEqual([])
      return
    }
    expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
    t.change('control', myself)
    t.input()
  },
)

it('does not revive a completed human step before the agent label catches up', async () => {
  const t = await controlledPane(true)
  await act(async () => {
    fireEvent.click(t.view.getAllByRole('button', { name: 'Done' })[0]!)
  })
  t.change('view')
  expect(t.modes()).toEqual([])
  t.view.rerender(<></>)
  t.view.rerender(pane)
  await t.live()
  expect(t.modes()).toEqual([])
})

it.each(['before', 'during'])(
  'keeps a grant received %s a repeated pane takeover without asking again',
  async (when) => {
    const t = mountPane('agent')
    t.ready('view')
    await t.live()
    const take = () => fireEvent.click(t.view.getAllByRole('button', { name: 'Take over' })[0]!)
    // The desktop can grant control before the pane label changes.
    await act(async () => take())
    if (when === 'before') t.change('control', myself)
    const reply = Promise.withResolvers<void>()
    t.command.mockReturnValueOnce(reply.promise)
    take()
    t.setControl('you')
    if (when === 'during') t.change('control', myself)
    t.input(false)
    await act(async () => reply.resolve())
    expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
    t.input()
  },
)

it.each(['task', 'holder'])('discards a late pane takeover after a change of %s', async (what) => {
  const t = mountPane('agent')
  t.ready('view', agentHolder, ownAgent)
  await t.live()
  const { promise, resolve } = Promise.withResolvers<void>()
  t.command.mockReturnValueOnce(promise)
  fireEvent.click(t.view.getAllByRole('button', { name: 'Take over' })[0]!)
  if (what === 'task') t.setControl('agent', 2)
  else t.change('view', other)
  await act(async () => resolve())
  t.setControl('you', what === 'task' ? 2 : 1)
  t.change('view')
  expect(t.modes()).toEqual([])
})

it.each(['error', 'expiry'])('reopens a self-controlled pane after %s', async (reason) => {
  vi.useFakeTimers()
  try {
    const t = await controlledPane(false)
    if (reason === 'error') {
      act(() => t.emit({ type: 'error', error: { code: 'unavailable', message: 'Lost' } }))
      fireEvent.click(t.view.getByText('Try again'))
    } else {
      t.view.rerender(<></>)
      act(() => vi.advanceTimersByTime(60001))
      t.view.rerender(pane)
    }
    expect(t.opens).toEqual(['view', 'control'])
    t.ready('control', myself)
    await t.live()
    t.input()
    expect(t.modes()).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

it.each(['failure', 'leave', 'disconnect'] as const)(
  'checks again on a fresh canvas after %s',
  async (reason) => {
    const t = mountPane('agent')
    t.ready('view')
    await t.live()
    let finish!: () => void
    if (reason === 'failure') t.request.mockRejectedValueOnce(new Error('offline'))
    else
      t.request.mockReturnValueOnce(
        new Promise((done) => {
          finish = () => done(idle)
        }),
      )
    await act(async () => t.view.rerender(page))
    const first = t.canvas()
    if (reason === 'disconnect') {
      vi.useFakeTimers()
      try {
        act(() => t.emit({ type: 'closed', transportDropped: true }))
        act(() => vi.advanceTimersByTime(1000))
        expect(t.opens).toEqual(['view', 'view'])
      } finally {
        vi.useRealTimers()
      }
      t.ready('view')
      await t.live()
    }
    t.view.rerender(<></>)
    if (reason !== 'failure') await act(async () => finish())
    expect(t.modes()).toEqual([])
    t.request.mockClear()
    await act(async () => t.view.rerender(page))
    expect(t.canvas()).not.toBe(first)
    expect(t.request).toHaveBeenCalledWith('host', 'remoteDesktop.status', {})
    expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
  },
)
const originalApi = window.kettu
const target: ScreenHandover = {
  requestId: 'win',
  hostId: 'host',
  hostName: 'Remote',
  mode: 'control',
  quality: 'auto',
  routeKind: 'direct',
  replaces: 'main',
}
function windowBridge() {
  let destination = target
  const open = vi.fn((next: ScreenHandover) => {
    destination = next
  })
  let update!: (list: ScreenWindowState[]) => void
  let lastFrame!: (frame: ScreenWindowLastFrame) => void
  let back!: () => void
  let signal: ((intent: { id: string; cancel: boolean }) => void) | undefined
  const close = vi.fn()
  const current = (watchOnly?: ScreenHandover['watchOnly'], choiceAt?: number) =>
    update([{ ...destination, taken: true, watchOnly, choiceAt }])
  const screenWindows = {
    open,
    list: async () => [],
    onChanged: (listener: typeof update) => {
      update = listener
    },
    onOpenFailed: vi.fn(),
    onLastFrame: (listener: typeof lastFrame) => {
      lastFrame = listener
    },
    close,
    handBack: async (hostId: string, requestId: string, id: string, cancel: boolean) => {
      if (hostId === target.hostId && requestId === target.requestId) signal?.({ id, cancel })
    },
  }
  const screen = {
    taken: current,
    failed: vi.fn(),
    saveLastFrame: vi.fn(),
    giveBack: (value: ScreenHandover) =>
      takeScreenBack({ ...value, requestId: destination.requestId }),
    onAskedBack: (listener: () => void) => {
      back = listener
      return () => {}
    },
    onHandBack: (listener: typeof signal) => {
      signal = listener
      return () => {
        signal = undefined
      }
    },
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: Object.create(originalApi, {
      screenWindows: { value: screenWindows },
      screen: { value: screen },
    }),
  })
  initScreenWindows()
  const thumbnail = (dataUrl: string) =>
    lastFrame({ hostId: destination.hostId, requestId: destination.requestId, dataUrl })
  return { current, open, close, back: () => back(), closed: () => update([]), thumbnail }
}

it.each(['return', 'close', 'unchosen'])(
  'carries manual quality across a separate renderer: %s',
  async (way) => {
    let saved: ScreenHandover['quality']
    const bridge = windowBridge()
    const preference = vi.fn(async (_host: string, value: ScreenHandover['quality'] | null) => {
      if (value) saved = value
      return saved ?? null
    })
    Object.defineProperty(window.kettu, 'remoteDesktop', {
      value: { qualityPreference: preference },
    })
    const t = mountPane('agent', undefined, page)
    await act(async () => {})
    t.ready('control', myself)
    await t.live()
    const choose = async (label: string, name: string) => {
      fireEvent.keyDown(within(document.body).getByRole('button', { name: label }), {
        key: 'ArrowDown',
      })
      await settle()
      await act(async () =>
        fireEvent.click(within(document.body).getByRole('menuitemradio', { name })),
      )
    }
    if (way !== 'unchosen') await choose('Quality', 'Crisp')
    act(() => moveScreenOut('host'))
    const next = bridge.open.mock.calls[0]![0]
    if (way === 'unchosen') expect(next).not.toHaveProperty('quality')
    else expect(next.quality).toBe('crisp')
    t.view.rerender(<></>)
    vi.resetModules()
    const second = await import('@renderer/stores/remote-desktop-sessions')
    const { ScreenRoot } = await import('@renderer/features/screen-window/screen-root')
    const { TooltipProvider: Tips } = await import('@renderer/components/ui/tooltip')
    const { applyLanguage: language } = await import('@renderer/lib/i18n')
    language('en')
    let emit!: (m: RemoteDesktopViewerInbound) => void
    const send = vi.fn()
    second.resetRemoteDesktopSessionsForTest({
      openBinaryViewer: (_, params) => {
        expect(params?.quality).toBe(next.quality)
        return {
          send,
          close() {},
          onMessage(fn) {
            emit = fn
            return () => {}
          },
        }
      },
      request: vi.fn().mockResolvedValue(idle),
    })
    const separate = render(
      <Tips>
        <ScreenRoot target={next} />
      </Tips>,
    )
    try {
      await act(async () => {})
      act(() => {
        emit({
          type: 'control',
          message: {
            type: 'session.ready',
            mode: 'control',
            viewerId: 'second',
            codec: 'jpeg',
            width: 300,
            height: 150,
            displays: [],
            activeDisplayIndex: 0,
            hardware: false,
          },
        })
        emit({ type: 'phase', phase: 'live', routeKind: 'direct' })
      })
      if (way !== 'unchosen') await choose('Quality, Crisp', 'Auto')
      expect(saved).toBe(way === 'unchosen' ? undefined : 'auto')
      if (way === 'close') {
        separate.unmount()
        act(() => bridge.closed())
        await act(async () => t.view.rerender(pane))
      } else {
        act(() => bridge.back())
        const attach = useScreenWindowsStore.getState().returning.host
        expect(attach?.quality).toBe(saved)
        await act(async () =>
          t.view.rerender(
            <TooltipProvider>
              <RemoteDesktopViewer hostId="host" name="Remote" routeKind="direct" attach={attach} />
            </TooltipProvider>,
          ),
        )
      }
      expect(t.qualities).toEqual([undefined, saved])
      expect(t.modes()).toEqual([])
      expect(preference.mock.calls.filter(([, value]) => value)).toHaveLength(
        way === 'unchosen' ? 0 : 2,
      )
    } finally {
      separate.unmount()
      second.resetRemoteDesktopSessionsForTest()
    }
  },
)

it.each(['Hand back', 'Done', 'owner', 'failed', 'close', 'return', 'resume', 'retry'] as const)(
  'keeps the hand-back local to the controlling window: %s',
  async (kind) => {
    const t = await controlledPane(kind === 'Done')
    const bridge = windowBridge()
    t.dock()
    // A second renderer has a separate connection pool, command listeners and UI.
    vi.resetModules()
    const second = await import('@renderer/stores/remote-desktop-sessions')
    expect(second.useRemoteDesktopSessionsStore).not.toBe(useRemoteDesktopSessionsStore)
    const { ScreenRoot } = await import('@renderer/features/screen-window/screen-root')
    const { TooltipProvider: WindowTips } = await import('@renderer/components/ui/tooltip')
    const fixtures = await import('./fixtures')
    fixtures.seedStores()
    let emit!: (msg: RemoteDesktopViewerInbound) => void
    const modes: (string | undefined)[] = []
    const sent = vi.fn()
    second.resetRemoteDesktopSessionsForTest({
      openBinaryViewer: (_, params) => {
        modes.push(params?.mode)
        return {
          send: sent,
          close() {},
          onMessage(cb) {
            emit = cb
            return () => {}
          },
        }
      },
      request: vi.fn().mockResolvedValue(idle),
    })
    const watching = kind === 'retry' || kind === 'close' || kind === 'return' || kind === 'resume'
    const separate = render(
      <WindowTips>
        <ScreenRoot target={watching ? { ...target, mode: 'view', replaces: undefined } : target} />
      </WindowTips>,
    )
    try {
      act(() => {
        emit({
          type: 'control',
          message: {
            type: 'session.ready',
            viewerId: 'second',
            mode: watching ? 'view' : 'control',
            activeController: watching ? null : { ...myself, viewerId: 'second' },
            codec: 'jpeg',
            hardware: false,
            width: 300,
            height: 150,
            displays: [],
            activeDisplayIndex: 0,
          },
        })
        emit({ type: 'phase', phase: 'live', routeKind: 'direct', viewerId: 'second' })
      })
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.viewerId).toBeNull()
      if (watching) {
        t.view.rerender(pane)
        expect(t.opens.at(-1)).toBe('control')
        t.ready('control', myself)
        await t.live()
        t.change('view')
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe('owner')
        if (kind === 'retry') {
          for (let attempt = 0; attempt < 2; attempt++) {
            act(() =>
              emit({ type: 'error', error: { code: 'unavailable', message: 'Disconnected' } }),
            )
            fireEvent.click(within(separate.container).getByRole('button', { name: 'Reconnect' }))
            expect(modes.at(-1)).toBe('view')
          }
          expect(modes).toEqual(['view', 'view', 'view'])
          expect(
            sent.mock.calls.filter(
              ([m]) =>
                m.type === 'session.takeOver' ||
                (m.type === 'session.setMode' && m.mode === 'control'),
            ),
          ).toEqual([])
          return
        }
        if (kind === 'resume') {
          await act(async () => {
            fireEvent.click(separate.container.querySelector('.k-rd-bar-readonly')!)
          })
          act(() =>
            emit({
              type: 'control',
              message: {
                type: 'mode.changed',
                viewerId: 'second',
                mode: 'control',
                activeController: null,
              },
            }),
          )
        }
        if (kind === 'return') {
          act(() => bridge.back())
          const attach = useScreenWindowsStore.getState().returning.host
          expect(attach?.initialMode).toBe('view')
          t.view.rerender(
            <TooltipProvider>
              <RemoteDesktopViewer hostId="host" name="Remote" routeKind="direct" attach={attach} />
            </TooltipProvider>,
          )
          await t.live()
          expect(bridge.close).toHaveBeenCalledExactlyOnceWith('host', 'win')
        }
        act(() => bridge.closed())
        t.view.rerender(<></>)
        disconnectRemoteDesktopSession('host')
        t.view.rerender(page)
        expect(t.opens.at(-1)).toBe(kind === 'resume' ? 'control' : 'view')
        return
      }
      const demote = () =>
        emit({
          type: 'control',
          message: {
            type: 'mode.changed',
            mode: 'view',
            activeController: null,
            viewerId: 'second',
          },
        })
      if (kind !== 'owner') {
        if (kind === 'failed') t.command.mockRejectedValueOnce(new Error('failed'))
        else
          t.command.mockImplementationOnce(async () => {
            demote()
          })
        await act(async () => {
          fireEvent.click(
            t.view.getByRole('button', { name: kind === 'Done' ? 'Done' : 'Hand back' }),
          )
        })
        expect(t.command).toHaveBeenCalledWith('computer.handBack', { sessionId: 'running' })
      }
      if (kind === 'owner' || kind === 'failed') act(demote)
      const expected = kind === 'owner' || kind === 'failed' ? 'owner' : undefined
      expect(second.useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe(expected)
      if (kind === 'owner') {
        t.setControl('asks')
        t.view.rerender(pane)
        expect(t.opens.at(-1)).toBe('view')
      }
      if (kind === 'Done') {
        act(() => bridge.back())
        const attach = useScreenWindowsStore.getState().returning.host
        expect(attach?.initialMode).toBe('view')
        t.view.rerender(
          <TooltipProvider>
            <RemoteDesktopViewer hostId="host" name="Remote" routeKind="direct" attach={attach} />
          </TooltipProvider>,
        )
        t.ready('view')
        await t.live()
        expect(bridge.close).toHaveBeenCalledExactlyOnceWith('host', 'win')
      }
      act(() => bridge.closed())
      t.view.rerender(<></>)
      if (kind === 'Done') {
        await act(async () => t.view.rerender(page))
        expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
        t.view.rerender(<></>)
      }
      disconnectRemoteDesktopSession('host')
      t.view.rerender(page)
      expect(t.opens.at(-1)).toBe(expected ? 'view' : 'control')
    } finally {
      separate.unmount()
      second.resetRemoteDesktopSessionsForTest()
    }
  },
)

function ReturnPage({ dirty }: { dirty: boolean }) {
  useUnsavedGuard({ scope: 'main', dirty, name: 'Workflow', onSave: () => true })
  const main = useViewStore((s) => s.main)
  const attach = useScreenWindowsStore((s) => s.returning.host)
  return (
    <TooltipProvider>
      <UnsavedGuardHost />
      {main.kind === 'remote-desktop' && attach && (
        <RemoteDesktopViewer hostId="host" name="Remote" routeKind="direct" attach={attach} />
      )}
    </TooltipProvider>
  )
}

it.each(['cancel', 'replace', 'close', 'choose view', 'owner', 'clear choice'] as const)(
  'guards window return behind an unsaved editor: %s',
  async (scenario) => {
    const t = mountPane('agent')
    const bridge = windowBridge()
    const clear = scenario === 'clear choice'
    t.view.rerender(<ReturnPage dirty />)
    act(() => bridge.current(clear ? 'user' : undefined, clear ? 1 : undefined))
    const giveBack = () =>
      act(() =>
        takeScreenBack(
          clear
            ? { ...target, mode: 'view', watchOnly: 'user', choiceAt: 1, replaces: undefined }
            : target,
        ),
      )
    const choice = scenario === 'choose view' ? 'user' : scenario === 'owner' ? 'owner' : undefined
    const press = async (name: string) =>
      act(async () => {
        fireEvent.click(t.view.getByRole('button', { name }))
      })
    const state = () => useScreenWindowsStore.getState().returning.host
    giveBack()
    expect(getUnsavedGuardSnapshot().pending).toBeTruthy()
    expect(bridge.close).not.toHaveBeenCalled()
    if (scenario === 'cancel' || scenario === 'replace' || scenario === 'close') {
      if (scenario === 'replace')
        act(() => {
          guardViewChange(() => {})
        })
      await press('Cancel')
      expect(getUnsavedGuardSnapshot().pending).toBeNull()
      expect(state()).toBeUndefined()
      if (scenario === 'close') {
        act(() => {
          bridge.current('user')
          bridge.closed()
        })
        t.view.rerender(page)
        expect(t.opens.at(-1)).toBe('view')
        return
      }
      t.view.rerender(<ReturnPage dirty={false} />)
      giveBack()
    } else {
      act(() => bridge.current(choice, clear ? 2 : undefined))
      await press('Don’t save')
    }
    const expected = choice || clear ? 'view' : 'control'
    expect(useViewStore.getState().main).toMatchObject({ kind: 'remote-desktop', hostId: 'host' })
    expect(t.opens).toEqual(['view', expected])
    expect(bridge.close).not.toHaveBeenCalled()
    t.ready(expected)
    await t.live()
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe(choice)
    expect(bridge.close).toHaveBeenCalledExactlyOnceWith('host', 'win')
    act(() => bridge.closed())
    t.view.rerender(<></>)
    disconnectRemoteDesktopSession('host')
    t.view.rerender(page)
    expect(t.opens.at(-1)).toBe(choice ? 'view' : 'control')
  },
)

it.each(['before attach', 'before ready', 'after ready', 'owner'] as const)(
  'uses the latest source choice during return: %s',
  async (when) => {
    const t = mountPane('agent')
    const bridge = windowBridge()
    t.view.rerender(<></>)
    const choice = when === 'owner' ? 'owner' : 'user'
    act(() => bridge.current())
    act(() => takeScreenBack(target))
    const attach = useScreenWindowsStore.getState().returning.host!
    if (when === 'before attach') act(() => bridge.current(choice))
    t.view.rerender(
      <TooltipProvider>
        <RemoteDesktopViewer hostId="host" name="Remote" routeKind="direct" attach={attach} />
      </TooltipProvider>,
    )
    if (when === 'before attach') {
      expect(t.opens.at(-1)).toBe('view')
      t.ready('view')
      await t.live()
    } else {
      expect(t.opens.at(-1)).toBe('control')
      if (when === 'after ready') t.ready('control', myself)
      act(() => bridge.current(choice))
      await t.live()
      if (when !== 'after ready') t.ready('control', myself)
      expect(bridge.close).not.toHaveBeenCalled()
      expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'view' }])
      t.change('view')
    }
    expect(bridge.close).toHaveBeenCalledExactlyOnceWith('host', 'win')
    expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
      mode: 'view',
      watchOnly: choice,
    })
    act(() => bridge.closed())
    t.view.rerender(<></>)
    disconnectRemoteDesktopSession('host')
    t.view.rerender(page)
    expect(t.opens.at(-1)).toBe('view')
  },
)

it.each([
  ['session', false],
  ['session', true],
  ['turn', false],
  ['turn', true],
] as const)('revokes a shared canvas when the %s changes (late grant: %s)', async (what, late) => {
  const t = mountPane('agent')
  t.ready('view')
  await t.live()
  await takePane(t)
  expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
  const canvas = t.canvas()
  if (!late) {
    t.change('control', myself)
    t.input()
  }
  t.send.mockClear()
  if (what === 'session')
    t.view.rerender(
      <TooltipProvider>
        <ComputerPane panel="waiting" />
      </TooltipProvider>,
    )
  else t.setControl('you', 2)
  if (late) t.change('control', myself)
  expect(t.canvas()).toBe(canvas)
  if (!late)
    expect(t.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'input',
        event: expect.objectContaining({ code: 'ArrowLeft', action: 'up' }),
      }),
    )
  expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'view' }])
  t.send.mockClear()
  fireEvent.keyDown(canvas, { code: 'ArrowLeft', key: 'ArrowLeft' })
  clickCanvas(canvas)
  expect(t.send.mock.calls.filter(([m]) => m.type === 'input')).toEqual([])
})

it.each([true, false])(
  'keeps the sleeping pane covered and lets its controller wake it (%s)',
  async (control) => {
    const t = control ? await controlledPane(false) : mountPane('agent')
    if (!control) {
      t.ready('view')
      await t.live()
    }
    act(() => {
      t.emit({
        type: 'control',
        message: { type: 'notice', code: 'screen_locked', message: '', afterSeq: t.lastSeq() },
      })
      t.emit({ type: 'control', message: { type: 'notice', code: 'display_asleep', message: '' } })
    })
    const cover = t.view.container.querySelector('.k-rd-overlay[data-locked]')
    expect(cover?.textContent).toMatch(/asleep/)
    expect(cover?.textContent?.includes('Move the mouse')).toBe(control)
    t.send.mockClear()
    t.input(control)
  },
)

it.each(['page', 'pane'])(
  'offers reconnect under a dark cover after unlock in the %s',
  async (surface) => {
    const t = surface === 'pane' ? await controlledPane(false) : mountPane('agent', undefined, page)
    if (surface === 'page') {
      t.ready('control', myself)
      await t.live()
    }
    const notify = (code: 'screen_locked' | 'screen_unlocked' | 'capture_failed') =>
      act(() =>
        t.emit({
          type: 'control',
          message: {
            type: 'notice',
            code,
            message: '',
            afterSeq: code === 'screen_locked' ? t.lastSeq() : undefined,
          },
        }),
      )
    notify('screen_locked')
    notify('capture_failed')
    expect(t.view.queryByText(/Retrying automatically/)).toBeNull()
    notify('screen_unlocked')
    notify('capture_failed')
    const cover = t.view.container.querySelector('.k-rd-overlay[data-locked]')
    expect(cover?.textContent).toMatch(/Retrying automatically/)
    expect(cover?.hasAttribute('data-soft')).toBe(false)
    expect(t.view.queryByText('The other computer is locked')).toBeNull()
    fireEvent.click(t.view.getByRole('button', { name: 'Dismiss' }))
    expect(t.view.queryByText(/Retrying automatically/)).toBeNull()
    expect(t.view.container.querySelector('.k-rd-overlay[data-locked]')).toBeTruthy()
    expect(t.opens).toHaveLength(1)
    fireEvent.click(t.view.getByRole('button', { name: 'Reconnect' }))
    expect(t.opens).toHaveLength(2)
  },
)

it.each([
  ['pane', pane, 'Try again'],
  ['page', page, 'Reconnect'],
] as const)(
  'keeps the %s covered until a picture or retry after sleep and unlock',
  async (_, surface, retry) => {
    vi.useFakeTimers()
    try {
      const t = mountPane('you', undefined, surface)
      t.ready('control', myself)
      await t.live()
      const notify = (
        code: 'screen_locked' | 'screen_unlocked' | 'display_asleep',
        afterSeq?: number,
      ) =>
        act(() =>
          t.emit({ type: 'control', message: { type: 'notice', code, message: '', afterSeq } }),
        )
      // The lock picture beat its notice. No more video arrives after the display sleeps.
      notify('screen_locked', t.lastSeq() - 1)
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.locked).toBe('pictured')
      notify('display_asleep')
      expect(t.view.container.querySelector('.k-rd-overlay')?.textContent).toMatch(/asleep/)
      notify('screen_unlocked')
      expect(t.view.queryByText(/asleep/)).toBeNull()
      expect(t.view.container.querySelector('.k-rd-overlay[data-locked]')).toBeTruthy()
      act(() => vi.advanceTimersByTime(15_000))
      fireEvent.click(t.view.getByRole('button', { name: retry }))
      expect(t.opens).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each([
  ['desktop', page],
  ['web', desktop(null)],
  ['pane', pane],
] as const)(
  'offers reconnect for a missing display across lock and unlock in the %s',
  async (_, surface) => {
    const t = mountPane('you', undefined, surface)
    t.ready('control', myself)
    await t.live()
    const notify = (code: 'no_active_display' | 'screen_locked' | 'screen_unlocked') =>
      act(() =>
        t.emit({
          type: 'control',
          message: {
            type: 'notice',
            code,
            message: '',
            afterSeq: code === 'screen_locked' ? t.lastSeq() : undefined,
          },
        }),
      )
    for (const code of ['no_active_display', 'screen_locked', 'screen_unlocked'] as const) {
      notify(code)
      expect(t.view.getByText(/Connect one or open the lid/)).toBeTruthy()
      expect(t.view.queryByText(/Move the mouse/)).toBeNull()
      expect(t.view.getByRole('button', { name: 'Reconnect' })).toBeTruthy()
    }
    fireEvent.click(t.view.getByRole('button', { name: 'Reconnect' }))
    expect(t.opens).toHaveLength(2)
  },
)

it.each([
  ['desktop', page],
  ['web', desktop(null)],
] as const)(
  'shows a working wake hint on an empty display list in the %s viewer',
  async (_, surface) => {
    const t = mountPane('you', undefined, surface)
    t.ready('control', myself)
    await t.live()
    act(() => {
      t.emit({
        type: 'control',
        message: { type: 'displays.changed', activeDisplayIndex: 0, displays: [] },
      })
      t.emit({ type: 'control', message: { type: 'notice', code: 'display_asleep', message: '' } })
      t.emit({ type: 'control', message: { type: 'notice', code: 'screen_locked', message: '' } })
    })
    expect(t.view.getByText(/Move the mouse/)).toBeTruthy()
    t.send.mockClear()
    fireEvent.keyDown(t.view.container.querySelector('.k-rd-stage')!, {
      code: 'ShiftLeft',
      key: 'Shift',
    })
    expect(t.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'input',
        event: expect.objectContaining({ kind: 'key', code: 'ShiftLeft' }),
      }),
    )
  },
)

it.each([
  ['desktop', page],
  ['web', desktop(null)],
] as const)(
  'offers retry 15 seconds after the replacement viewer goes live on %s',
  async (_, surface) => {
    vi.useFakeTimers()
    try {
      const t = mountPane('you', undefined, surface)
      t.ready('control', myself)
      await t.live()
      act(() => {
        t.emit({
          type: 'control',
          message: { type: 'notice', code: 'screen_locked', message: '', afterSeq: t.lastSeq() },
        })
        t.emit({ type: 'phase', phase: 'live', viewerId: 'replacement', routeKind: 'p2p' })
      })
      act(() => vi.advanceTimersByTime(14_999))
      expect(t.view.queryByRole('button', { name: 'Reconnect' })).toBeNull()
      act(() => vi.advanceTimersByTime(1))
      fireEvent.click(t.view.getByRole('button', { name: 'Reconnect' }))
      expect(t.opens).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  },
)

describe.each(['window', 'web', 'pane'] as const)('reconnecting in the %s', (surface) => {
  it.each([
    'legacy lock',
    'numbered lock',
    'unlocked',
    'legacy picture',
    'numbered picture',
    'explicit unlock',
  ] as const)('shows only the appropriate picture after a drop (%s)', async (state) => {
    vi.useFakeTimers()
    try {
      // Separate keys stand in for the two windows' independent session stores.
      const hostId = surface === 'web' ? null : surface === 'window' ? 'child' : 'host'
      const thumbnail = surface === 'window' ? vi.fn<(url: string) => void>() : undefined
      const t = mountPane('you', undefined, surface === 'pane' ? pane : desktop(hostId, thumbnail))
      const key = hostId ?? 'self'
      const current = () => useRemoteDesktopSessionsStore.getState().byKey[key]!
      const mainFrame = () => useRemoteDesktopSessionsStore.getState().byKey.host?.lastFrameDataUrl
      if (thumbnail) {
        const bridge = windowBridge()
        act(() => bridge.current())
        thumbnail.mockImplementation(bridge.thumbnail)
      }
      t.ready('control', myself)
      const canvas = t.canvas()
      // The thumbnail canvas copies the visible canvas without painting a new video frame.
      const paints = () => t.drawImage.mock.calls.filter(([source]) => source !== canvas)
      const original = 'data:image/jpeg;base64,AA=='
      const blank = 'data:image/jpeg;base64,AQ=='
      const second = 'data:image/jpeg;base64,Ag=='
      let image = blank
      t.drawImage.mockImplementation((source) => {
        if (source !== canvas) image = paints().length === 1 ? original : second
      })
      t.clearRect.mockImplementation(() => {
        image = blank
      })
      vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation(() => image)
      await t.live()
      expect(paints()).toHaveLength(1)
      if (thumbnail) {
        expect(thumbnail).toHaveBeenLastCalledWith(original)
        expect(mainFrame()).toBe(original)
      }
      act(() => setRemoteDesktopLastFrame(hostId, 'Remote', original))
      expect(current().lastFrameDataUrl).toBe(original)
      const numbered = state === 'numbered lock' || state === 'numbered picture'
      const pictured =
        state === 'legacy picture' || state === 'numbered picture' || state === 'explicit unlock'
      const cover =
        state === 'legacy lock' || state === 'numbered lock' || state === 'legacy picture'
      if (state !== 'unlocked') {
        act(() =>
          t.emit({
            type: 'control',
            message: {
              type: 'notice',
              code: 'screen_locked',
              message: '',
              ...(numbered ? { afterSeq: t.lastSeq() } : {}),
            },
          }),
        )
        expect(current().locked).toBe('dark')
        if (numbered) expect(current().lockAfterSeq).toBe(t.lastSeq())
      }
      if (pictured) {
        act(() => vi.advanceTimersByTime(3001))
        await t.live(3_001_000, false)
        expect(current().locked).toBe('pictured')
        expect(image).toBe(second)
        if (thumbnail && !numbered) expect(mainFrame()).toBe(original)
      }
      if (state === 'explicit unlock') {
        act(() =>
          t.emit({
            type: 'control',
            message: { type: 'notice', code: 'screen_unlocked', message: '' },
          }),
        )
        expect(current().locked).toBeNull()
      }
      const previous = image
      t.clearRect.mockClear()
      let clearedAtDrop: boolean | undefined
      const stop = useRemoteDesktopSessionsStore.subscribe(({ byKey }) => {
        if (byKey[key]?.phase !== 'reconnecting' || clearedAtDrop !== undefined) return
        clearedAtDrop = t.clearRect.mock.calls.length > 0
        if (cover) {
          expect(byKey[key]).toMatchObject({ heldFrame: false, lastFrameDataUrl: null })
          if (thumbnail) expect(mainFrame()).toBe(blank)
        }
      })
      try {
        act(() => t.emit({ type: 'closed', transportDropped: true }))
      } finally {
        stop()
      }
      expect(clearedAtDrop).toBe(cover)
      if (cover) expect(t.clearRect).toHaveBeenCalledWith(0, 0, canvas.width, canvas.height)
      const waiting = () => {
        expect(current().lockAfterSeq).toBeUndefined()
        expect(t.view.queryByText(/Unlock it at the computer itself/)).toBeNull()
        expect(t.canvas()).toBe(canvas)
        expect(paints()).toHaveLength(pictured ? 2 : 1)
        expect(image).toBe(cover ? blank : previous)
        expect(t.view.container.querySelector('.k-rd-poster')).toBeNull()
        expect(current()).toMatchObject({ hasFirstFrame: false, heldFrame: !cover })
        if (thumbnail) {
          const expected = cover ? blank : numbered ? second : original
          expect(thumbnail).toHaveBeenLastCalledWith(expected)
          expect(mainFrame()).toBe(expected)
        }
        if (cover) expect(current().lastFrameDataUrl).toBeNull()
        else expect(t.clearRect).not.toHaveBeenCalled()
      }
      waiting()
      act(() => vi.advanceTimersByTime(0))
      expect(t.opens).toHaveLength(2)
      waiting()
      if (pictured) {
        act(() => t.emit({ type: 'error', error: { code: 'host_offline', message: '' } }))
        expect(current().phase).toBe('reconnecting')
        waiting()
        act(() => vi.advanceTimersByTime(1_000))
        expect(t.opens).toHaveLength(3)
        waiting()
      }
      t.ready('control', { ...myself, viewerId: 'again' }, undefined, 'again')
      waiting()
      act(() =>
        t.emit({ type: 'phase', phase: 'live', viewerId: 'again', routeKind: 'lan-direct' }),
      )
      expect(current()).toMatchObject({ phase: 'live', locked: null })
      waiting()
      await t.live(4_000_000, false)
      expect(paints()).toHaveLength(pictured ? 3 : 2)
      expect(current()).toMatchObject({ hasFirstFrame: true, heldFrame: false, locked: null })
    } finally {
      vi.useRealTimers()
    }
  })
})

it('offers to reconnect over the last picture in the computer pane', async () => {
  const t = mountPane('you')
  t.ready('control', myself)
  await t.live()
  const canvas = t.canvas()
  act(() =>
    t.emit({ type: 'control', message: { type: 'notice', code: 'capture_failed', message: '' } }),
  )
  expect(t.view.getByText(/Retrying automatically/)).toBeTruthy()
  expect(t.canvas()).toBe(canvas)
  fireEvent.click(t.view.getByRole('button', { name: 'Reconnect' }))
  expect(t.opens).toHaveLength(2)
  expect(t.view.queryByText(/Retrying automatically/)).toBeNull()
})

it('resumes a paused page with a clear poster but waits for a real frame before input', async () => {
  vi.useFakeTimers()
  try {
    const t = mountPane('agent', undefined, page)
    t.ready('control', myself)
    await t.live()
    const open = async (away = <></>) => {
      t.view.rerender(away)
      await act(async () => t.view.rerender(page))
      expect(t.view.container.querySelector('.k-rd-poster')?.getAttribute('src')).toBe(
        'data:image/jpeg;base64,AA==',
      )
      expect(t.view.container.querySelector('.k-rd-viewport[data-waiting]')).toBeNull()
      expect(t.view.container.querySelector('.k-rd-overlay[data-soft]')).toBeNull()
      const before = inputs().length
      press()
      expect(inputs()).toHaveLength(before)
    }
    const press = () =>
      fireEvent.keyDown(t.view.container.querySelector('.k-rd-stage')!, {
        key: 'ArrowLeft',
        code: 'ArrowLeft',
      })
    const inputs = () => t.send.mock.calls.filter(([m]) => m.type === 'input')
    await open()
    await open()
    await t.live()
    press()
    expect(inputs()).toHaveLength(1)
    expect(t.view.container.querySelector('.k-rd-poster, .k-rd-cursor')).toBeNull()
    await open()
    act(() => vi.advanceTimersByTime(900))
    await open(desktop('second'))
    act(() => vi.advanceTimersByTime(601))
    expect(t.view.container.querySelector('.k-rd-overlay[data-soft]')).toBeTruthy()
    act(() => vi.advanceTimersByTime(13500))
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.viewerError?.code).toBe(
      'frame_timeout',
    )
    expect(t.opens).toEqual(['control', 'control'])
    expect(t.modes()).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  ['pane', pane],
  ['page', page],
] as const)(
  'resumes the %s after missing a visibility change while unmounted',
  async (_, surface) => {
    vi.useFakeTimers()
    try {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
      const t = mountPane('you', undefined, surface)
      t.ready('control', myself)
      await t.live()
      hidden.mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
      t.view.rerender(<></>)
      hidden.mockReturnValue(false)
      t.send.mockClear()
      t.view.rerender(surface)
      expect(t.send).toHaveBeenCalledWith({ type: 'video.pause', paused: false })
      expect(t.send).toHaveBeenCalledWith({ type: 'video.requestKeyframe' })
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.hasFirstFrame).toBe(false)
      t.input(false)
      act(() => vi.advanceTimersByTime(15_001))
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.viewerError?.code).toBe(
        'frame_timeout',
      )
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each([
  ['pane', pane],
  ['page', page],
] as const)('keeps a %s mounted in the background paused until visible', async (_, surface) => {
  vi.useFakeTimers()
  try {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const t = mountPane('you', undefined, surface)
    t.ready('control', myself)
    await t.live()
    t.view.rerender(<></>)
    hidden.mockReturnValue(true)
    t.send.mockClear()
    t.view.rerender(surface)
    act(() => vi.advanceTimersByTime(16_000))
    expect(t.send).not.toHaveBeenCalledWith({ type: 'video.pause', paused: false })
    expect(t.send).not.toHaveBeenCalledWith({ type: 'video.requestKeyframe' })
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(t.send).toHaveBeenCalledWith({ type: 'video.pause', paused: false })
    expect(t.send).toHaveBeenCalledWith({ type: 'video.requestKeyframe' })
    await t.live(2)
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.hasFirstFrame).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})
