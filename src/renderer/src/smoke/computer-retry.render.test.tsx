import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { RemoteDesktopPage } from '@renderer/features/remote-desktop/remote-desktop-page'
import { ScreenRoot } from '@renderer/features/screen-window/screen-root'
import { MotionGlobalConfig } from 'motion/react'
import { Window as TestWindow } from 'happy-dom'
import { afterEach, expect, it, vi } from 'vitest'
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
  dismissRemoteDesktopClipboardNotice,
  reconnectRemoteDesktopSession,
  resetRemoteDesktopSessionsForTest,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import type { ScreenHandover, ScreenWindowState } from '@shared/screen-window'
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
  openScreenInOwnWindow,
  takeScreenBack,
  resetScreenWindowsForTest,
} from '@renderer/stores/screen-windows'
import { seedStores } from './fixtures'

MotionGlobalConfig.skipAnimations = true
vi.mock('@renderer/features/screen-window/api', () => ({
  get screenApi() {
    return window.kettu
  },
}))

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
const desktop = (hostId: string) => (
  <TooltipProvider>
    <RemoteDesktopViewer key={hostId} hostId={hostId} name="Remote" routeKind="lan-direct" />
  </TooltipProvider>
)
const page = desktop('host')
function mountPane(
  control: 'agent' | 'you' | 'asks',
  request = vi.fn().mockResolvedValue(idle),
  initial = pane,
  waitingHost = 'host',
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
    const waiting = { ...value, remoteHost: { ...value.remoteHost, hostId: waitingHost } }
    useThreadsStore.setState({
      replicas: {
        running: { state: { session: { computer: value, turnStartedAt }, order: [], byId: {} } },
        waiting: { state: { session: { computer: waiting, turnStartedAt }, order: [], byId: {} } },
      } as never,
    })
  }
  update(computer)
  let emit!: (message: RemoteDesktopViewerInbound) => void
  let emitSecond!: typeof emit
  let rpc: ((event: RemoteDesktopEvent) => void) | undefined
  const send = vi.fn()
  const secondSend = vi.fn()
  const opens: (string | undefined)[] = []
  const command = vi.spyOn(hostApi, 'host').mockResolvedValue(undefined)
  resetRemoteDesktopSessionsForTest({
    openBinaryViewer: (hostId, params) => {
      opens.push(params?.mode)
      return {
        send: hostId === 'second' ? secondSend : send,
        close() {},
        onMessage(listener) {
          if (hostId === 'second') emitSecond = listener
          else emit = listener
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
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA==')
  const view = render(initial)
  const screen = { viewerId: 'v', displays: [], activeDisplayIndex: 0, width: 300, height: 150 }
  const ready = (
    mode: 'view' | 'control',
    activeController: RemoteDesktopControllerInfo | null = null,
    agentOperator?: typeof scout,
    clipboard = false,
    capabilities?: string[],
  ) =>
    act(() =>
      emit({
        type: 'control',
        message: {
          type: 'session.ready',
          mode,
          ...screen,
          activeController,
          agentOperator,
          clipboard,
          capabilities,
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
  const live = (displayIndex = 0, deliver = emit) =>
    act(async () => {
      const packet = {
        kind: 'jpeg' as const,
        displayIndex,
        cursorIncluded: false,
        hardwareEncoded: false,
        seq: 1,
        timestampUs: 1,
        width: 300,
        height: 150,
        payload: new Uint8Array([255, 216, 255, 217]),
      }
      if (rpc && deliver === emit)
        return rpc({ ...packet, type: 'remoteDesktop.frame', viewerId: 'v', data: packet.payload })
      deliver({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
      deliver({ type: 'video', packet })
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
    command,
    dock,
    request,
    modes: () =>
      send.mock.calls
        .map(([msg]) => msg)
        .filter((msg) => msg.type === 'session.setMode' || msg.type === 'session.takeOver'),
    canvas,
    live,
    secondLive: () => live(0, emitSecond),
    secondSend,
    send,
    emit: (message: RemoteDesktopViewerInbound) => emit(message),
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
function windowBridge(standalone = false, smallScreen = async () => 'app-small') {
  let update!: (list: ScreenWindowState[]) => void
  let back!: () => void
  let signal: ((intent: { id: string; cancel: boolean }) => void) | undefined
  const close = vi.fn()
  const current = (watchOnly?: ScreenHandover['watchOnly'], choiceAt?: number) =>
    update([{ ...target, taken: true, watchOnly, choiceAt }])
  const screenWindows = {
    showMain: vi.fn(),
    open: vi.fn(),
    list: async () => [],
    onChanged: (listener: typeof update) => {
      update = listener
    },
    onOpenFailed: vi.fn(),
    onLastFrame: vi.fn(),
    close,
    handBack: async (hostId: string, requestId: string, id: string, cancel: boolean) => {
      if (hostId === target.hostId && requestId === target.requestId) signal?.({ id, cancel })
    },
  }
  const screen = {
    taken: standalone ? vi.fn() : current,
    failed: vi.fn(),
    saveLastFrame: vi.fn(),
    giveBack: (value: ScreenHandover) => takeScreenBack({ ...value, requestId: 'win' }),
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
    close: vi.fn(),
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: Object.create(originalApi, {
      screenWindows: { value: screenWindows },
      screen: { value: screen },
      smallScreen: { value: smallScreen },
    }),
  })
  initScreenWindows()
  return { current, close, back: () => back(), closed: () => update([]) }
}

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

function SmallWindowPage() {
  const hub = useViewStore((s) => s.main.kind === 'remote-desktop-hub')
  return hub ? null : <RemoteDesktopPage hostId="host" hostName="Remote" />
}

it.each([
  'main',
  'standalone',
  'standalone close',
  'switch focus',
  'resize',
  'wheel',
  'mirror',
  'pane takeover',
  'pane restore before grant',
  'pane restore after grant',
  'pane asks',
  'pane switch hosts',
  'pane switch displays',
  'pane asks reply while closed',
  'pane asks reply after reopen',
  'paste',
  'shared paste',
  'watch clipboard',
  'blur clipboard',
  'return clipboard',
  'double click',
  'counted double click',
  'hidden during shrink',
  'small watchdog',
  'restore watchdog',
  'permission_lost',
  'open from card',
  'close with settings',
  'cancel restore',
  'fullscreen',
  'read only',
  'close',
  'taken',
  'lost',
  'reconnecting',
  'screen_locked',
  'screen_saver_protected',
] as const)('uses the original desktop connection in a small window: %s', async (kind) => {
  let finishShrink!: (name: string) => void
  const waiting = new Promise<string>((resolve) => {
    finishShrink = resolve
  })
  const bridge = windowBridge(
    kind.startsWith('standalone'),
    kind === 'hidden during shrink' ? () => waiting : undefined,
  )
  const paneClipboard = kind === 'pane takeover' || kind === 'pane asks'
  const sharing = kind.endsWith('clipboard') || kind === 'shared paste' || paneClipboard
  const clipboard = {
    read: vi.fn().mockResolvedValue({ kind: 'text', text: 'Local' }),
    write: vi.fn().mockResolvedValue(undefined),
  }
  if (sharing) {
    Object.defineProperty(window.kettu, 'remoteDesktop', {
      value: Object.create(originalApi.remoteDesktop, { clipboard: { value: clipboard } }),
    })
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  }
  const stop = vi.fn()
  const capture = vi.fn(() => stop)
  if (kind === 'fullscreen') {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(window.kettu, 'remoteDesktop', {
      value: Object.create(originalApi.remoteDesktop, { systemKeys: { value: { capture } } }),
    })
  }
  const child = new TestWindow() as unknown as Window & typeof globalThis
  if (sharing) vi.spyOn(child.document, 'hasFocus').mockReturnValue(true)
  const move = vi.fn()
  Object.defineProperty(child, 'moveTo', { value: move })
  const open = vi.spyOn(window, 'open').mockReturnValue(child)
  vi.spyOn(child, 'close').mockImplementation(() => {})
  const childDraw = vi.fn()
  const original = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')
  const originalExit = Object.getOwnPropertyDescriptor(document, 'exitFullscreen')
  const full = (value: Element | null) => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value })
    fireEvent(document, new Event('fullscreenchange'))
  }
  const exit = vi.fn(async () => full(null))
  const stand = kind.startsWith('standalone')
  const restorePane = kind.startsWith('pane restore')
  const initialMode = kind === 'read only' ? 'view' : 'control'
  const mode = restorePane ? 'view' : initialMode
  const t = mountPane(
    'you',
    undefined,
    <TooltipProvider>
      {stand ? <ScreenRoot target={target} /> : <SmallWindowPage />}
    </TooltipProvider>,
    kind === 'pane switch hosts' ? 'second' : 'host',
  )
  // happy-dom may share the canvas prototype between windows. Track the actual paint target.
  const paneLost = vi.fn(() => false)
  t.getContext.mockReturnValue({ drawImage: t.drawImage, isContextLost: paneLost } as never)
  vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return (
      this.ownerDocument === child.document
        ? { drawImage: childDraw }
        : { drawImage: t.drawImage, isContextLost: paneLost }
    ) as never
  })
  try {
    if (!stand)
      act(() =>
        useViewStore.setState({
          main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
        }),
      )
    t.ready(
      initialMode,
      initialMode === 'control' ? myself : other,
      undefined,
      sharing,
      kind === 'counted double click' ? ['input.clicks'] : undefined,
    )
    await t.live()
    if (restorePane) {
      await act(async () => fireEvent.click(t.view.container.querySelector('.k-rd-bar-readonly')!))
      t.change('view')
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe('user')
    }
    if (kind === 'fullscreen') {
      Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true })
      full(t.view.container.querySelector('.k-rd-page'))
      expect(capture).toHaveBeenCalledOnce()
    }
    const before = useRemoteDesktopSessionsStore.getState().byKey.host!
    if (mode === 'control') {
      fireEvent.keyDown(t.view.container.querySelector('.k-rd-stage')!, {
        code: 'ArrowLeft',
        key: 'ArrowLeft',
      })
      expect(t.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'input',
          event: expect.objectContaining({ code: 'ArrowLeft', action: 'down' }),
        }),
      )
    }
    t.send.mockClear()
    if (kind.endsWith('watchdog')) vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(t.view.getByRole('button', { name: 'Shrink to a small window' }))
    })
    if (kind === 'hidden during shrink') {
      expect(open).not.toHaveBeenCalled()
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
      await act(async () => finishShrink('app-small'))
      expect(t.send.mock.calls.map(([m]) => m).filter((m) => m.type.startsWith('video.'))).toEqual([
        { type: 'video.pause', paused: true },
        { type: 'video.pause', paused: false },
        { type: 'video.requestKeyframe' },
      ])
    }
    if (kind === 'fullscreen') {
      expect(exit).toHaveBeenCalledOnce()
      expect(stop).toHaveBeenCalledOnce()
    }
    expect(open).toHaveBeenCalledWith('about:blank', 'app-small')
    const mini = within(child.document.body)
    const picture = child.document.querySelector('canvas')!
    expect(picture).toBeTruthy()
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.hasFirstFrame).toBe(false)
    expect(mini.queryByRole('button', { name: 'Control here' })).toBeNull()
    if (kind.endsWith('watchdog')) {
      if (kind === 'restore watchdog') {
        await t.live()
        t.send.mockClear()
        fireEvent.click(mini.getByRole('button', { name: 'Back to large window' }))
      }
      const frames = () =>
        t.send.mock.calls.filter(([m]) => m.type === 'video.requestKeyframe').length
      expect(frames()).toBe(1)
      act(() => vi.advanceTimersByTime(1500))
      expect(frames()).toBe(2)
      act(() => vi.advanceTimersByTime(2500))
      expect(frames()).toBe(3)
      if (kind === 'small watchdog') await t.live()
      act(() => vi.advanceTimersByTime(11000))
      const after = useRemoteDesktopSessionsStore.getState().byKey.host!
      if (kind === 'small watchdog')
        expect(after).toMatchObject({
          phase: 'live',
          viewerId: before.viewerId,
          mode: before.mode,
          routeKind: before.routeKind,
          quality: before.quality,
        })
      else expect(after.viewerError?.code).toBe('frame_timeout')
      expect(t.opens).toHaveLength(1)
      expect(t.modes()).toEqual([])
      return
    }
    await t.live()
    act(() =>
      t.emit({
        type: 'control',
        message: { type: 'cursor.state', shape: 'arrow', x: 0.4, y: 0.6, visible: true },
      }),
    )
    expect(Boolean(child.document.querySelector('.k-rd-cursor'))).toBe(mode === 'view')
    if (!stand) expect(t.view.getByText('Watching in a small window')).toBeTruthy()
    if (mode === 'control') {
      expect(t.send).toHaveBeenCalledWith({ type: 'input.releaseAll' })
      expect(
        t.send.mock.calls.some(
          ([m]) => m.type === 'input' && m.event.kind === 'key' && m.event.action === 'up',
        ),
      ).toBe(true)
    }
    t.send.mockClear()
    const press = () => fireEvent.keyDown(picture, { code: 'ArrowLeft', key: 'ArrowLeft' })
    press()
    fireEvent.pointerDown(picture, { pointerId: 1, button: 0 })
    fireEvent.pointerMove(picture, { pointerId: 1 })
    fireEvent.pointerUp(picture, { pointerId: 1, button: 0 })
    fireEvent.wheel(picture, { deltaY: 5 })
    expect(move).toHaveBeenCalledOnce()
    expect(t.send).not.toHaveBeenCalled()
    const clickPicture = (canvas: HTMLCanvasElement, detail = 1) => {
      canvas.setPointerCapture = vi.fn()
      canvas.releasePointerCapture = vi.fn()
      const point = { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 20, clientY: 15 }
      fireEvent.pointerDown(canvas, point)
      fireEvent.mouseDown(canvas, { ...point, detail })
      fireEvent.pointerUp(canvas, point)
    }
    const inputs = () =>
      t.send.mock.calls.flatMap(([m]) => (m.type === 'input' ? [m.event.kind] : []))
    const receive = async (id: number) =>
      act(async () => {
        t.emit({
          type: 'control',
          message: { type: 'clipboard', id, part: 0, parts: 1, text: 'Remote ' + id },
        })
      })
    const receiveLong = () => {
      act(() => t.emit({ type: 'control', message: { type: 'clipboard.long' } }))
      return useRemoteDesktopSessionsStore.getState().byKey.host?.clipboardNotice
    }
    if (kind.endsWith('clipboard')) {
      await receive(1)
      expect.soft(clipboard.write).not.toHaveBeenCalled()
      expect(clipboard.read).not.toHaveBeenCalled()
      await act(async () => {
        fireEvent.click(mini.getByRole('button', { name: 'Control here' }))
      })
      await receive(2)
      expect(clipboard.write.mock.calls.at(-1)?.[0]).toBe('Remote 2')
      clipboard.write.mockClear()
      clipboard.read.mockClear()
      if (kind === 'return clipboard') {
        fireEvent.click(mini.getByRole('button', { name: 'Back to large window' }))
        await receive(3)
        expect(clipboard.write).not.toHaveBeenCalled()
        await t.live()
        await receive(4)
        expect(clipboard.write.mock.calls.at(-1)?.[0]).toBe('Remote 4')
        return
      }
      // Both sides now hold the same text. A copy while watching changes only the remote side.
      clipboard.read.mockResolvedValue({ kind: 'text', text: 'Remote 2' })
      const operate = (on: boolean) =>
        act(async () => {
          if (kind === 'watch clipboard')
            fireEvent.click(mini.getByRole('button', { name: on ? 'Control here' : 'Read-only' }))
          else child.dispatchEvent(new Event(on ? 'focus' : 'blur'))
        })
      await operate(false)
      t.send.mockClear()
      await receive(3)
      await act(async () => {
        fireEvent.paste(picture, { clipboardData: { getData: () => 'ignored' } })
      })
      expect(clipboard.write).not.toHaveBeenCalled()
      expect(clipboard.read).not.toHaveBeenCalled()
      expect(inputs()).toEqual([])
      const copies = () => t.send.mock.calls.flatMap(([m]) => (m.type === 'clipboard' ? [m] : []))
      await operate(true)
      expect(copies()).toEqual([expect.objectContaining({ text: 'Remote 2' })])
      expect(copies()[0]).not.toHaveProperty('paste')
      await act(async () => {
        fireEvent.paste(picture, { clipboardData: { getData: () => 'Remote 2' } })
      })
      expect(copies().slice(1)).toEqual([
        expect.objectContaining({ text: 'Remote 2', paste: true }),
      ])
      await operate(false)
      await receive(4)
      clipboard.read.mockResolvedValue({ kind: 'private' })
      await operate(true)
      expect(copies()).toHaveLength(2)
      expect(clipboard.write).not.toHaveBeenCalled()
      expect(t.modes()).toEqual([])
      return
    }
    if (kind.startsWith('pane ')) {
      t.change('view', agentHolder)
      t.setControl('agent')
      t.view.rerender(pane)
      const asks = kind.startsWith('pane asks')
      if (kind.startsWith('pane asks reply')) {
        const old = Promise.withResolvers<typeof idle>()
        const current = Promise.withResolvers<typeof idle>()
        t.request.mockClear().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        t.setControl('asks')
        expect(t.request).toHaveBeenCalledTimes(1)
        t.view.rerender(<></>)
        if (kind === 'pane asks reply while closed') await act(async () => old.resolve(idle))
        t.view.rerender(pane)
        if (kind === 'pane asks reply after reopen') await act(async () => old.resolve(idle))
        expect(t.modes()).toEqual([])
        expect(t.request).toHaveBeenCalledTimes(2)
        await act(async () => current.resolve(idle))
        expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
      } else if (asks) {
        t.change('view')
        t.setControl('asks')
        expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
      } else {
        await takePane(t)
        expect(t.modes()).toEqual([{ type: 'session.takeOver' }])
      }
      if (restorePane) {
        t.change('view')
        if (kind === 'pane restore after grant') t.change('control', myself)
        fireEvent.click(mini.getByRole('button', { name: 'Back to large window' }))
        t.view.rerender(page)
        await t.live()
        if (kind === 'pane restore before grant') t.change('control', myself)
        pageInput(t)
        expect(inputs()).toEqual([])
        expect(t.modes()).toEqual([
          { type: 'session.takeOver' },
          { type: 'session.setMode', mode: 'view' },
        ])
        expect(t.opens).toHaveLength(1)
        return
      }
      t.change('control', myself)
      const mirror = t.canvas()
      fireEvent.keyDown(mirror, { key: 'ArrowLeft', code: 'ArrowLeft' })
      expect(inputs()).toEqual([])
      if (paneClipboard) {
        await receive(1)
        expect(clipboard.write).not.toHaveBeenCalled()
        expect(receiveLong()).toBeNull()
      }
      await t.live()
      t.send.mockClear()
      press()
      clickPicture(picture)
      expect(inputs()).toEqual([])
      t.input()
      clickPicture(mirror)
      expect(inputs()).toEqual(['key', 'mouseButton', 'mouseButton'])
      if (kind === 'pane switch hosts' || kind === 'pane switch displays') {
        const hosts = kind === 'pane switch hosts'
        if (hosts) {
          t.view.rerender(
            <TooltipProvider>
              <ComputerPane panel="waiting" />
            </TooltipProvider>,
          )
          t.drawImage.mockClear()
          await t.secondLive()
          expect(t.drawImage).toHaveBeenCalledOnce()
          expect(useRemoteDesktopSessionsStore.getState().byKey.second?.hasFirstFrame).toBe(true)
          t.view.rerender(pane)
        } else {
          const displays = [0, 1].map((index) => ({
            id: index + 1,
            index,
            name: String(index),
            width: 300,
            height: 150,
            scaleFactor: 1,
            primary: index === 0,
          }))
          const report = (activeDisplayIndex: number) =>
            act(() =>
              t.emit({
                type: 'control',
                message: { type: 'displays.changed', activeDisplayIndex, displays },
              }),
            )
          report(0)
          await t.live()
          t.send.mockClear()
          t.input()
          fireEvent.click(t.view.container.querySelectorAll('.kp-cdisplay-btn')[1]!)
          expect(t.send).toHaveBeenCalledWith({ type: 'session.selectDisplay', displayIndex: 1 })
          report(1)
          childDraw.mockClear()
          t.drawImage.mockClear()
          paneLost.mockReturnValue(true)
          await t.live(1)
          expect(childDraw).toHaveBeenCalledOnce()
          expect(t.drawImage).not.toHaveBeenCalled()
          expect(useRemoteDesktopSessionsStore.getState().byKey.host?.hasFirstFrame).toBe(true)
          paneLost.mockReturnValue(false)
        }
        t.send.mockClear()
        fireEvent.keyDown(t.canvas(), { key: 'ArrowLeft', code: 'ArrowLeft' })
        clickPicture(t.canvas())
        expect(inputs()).toEqual([])
        await t.live(hosts ? 0 : 1)
        press()
        clickPicture(picture)
        t.input()
        expect(inputs()).toEqual(['key'])
        expect(t.secondSend.mock.calls.filter(([m]) => m.type === 'input')).toEqual([])
        expect(t.opens).toHaveLength(hosts ? 2 : 1)
        expect(child.close).not.toHaveBeenCalled()
        return
      }
      if (paneClipboard) {
        vi.mocked(document.hasFocus).mockReturnValue(true)
        act(() => mirror.focus())
        await receive(2)
        expect.soft(clipboard.write.mock.calls.map(([text]) => text)).toEqual(['Remote 2'])
        expect.soft(receiveLong()).toEqual({ kind: 'long' })
        act(() => dismissRemoteDesktopClipboardNotice('host'))
        clipboard.write.mockClear()
      }
      await act(async () => {
        fireEvent.click(t.view.getAllByRole('button', { name: asks ? 'Done' : 'Hand back' })[0]!)
      })
      t.change('view', agentHolder)
      t.setControl('agent')
      t.send.mockClear()
      fireEvent.keyDown(mirror, { key: 'ArrowRight', code: 'ArrowRight' })
      clickPicture(mirror)
      expect(inputs()).toEqual([])
      if (paneClipboard) {
        await receive(3)
        expect(clipboard.write).not.toHaveBeenCalled()
        expect(receiveLong()).toBeNull()
      }
      expect(t.opens).toHaveLength(1)
      return
    }
    if (kind === 'mirror') {
      t.view.rerender(pane)
      childDraw.mockClear()
      t.drawImage.mockClear()
      await t.live()
      expect(t.drawImage).toHaveBeenCalledOnce()
      expect(childDraw).toHaveBeenCalledOnce()
      expect(t.canvas().className).not.toContain('interactive')
      t.setControl('agent')
      expect(t.modes()).toEqual([])
      expect(t.opens).toHaveLength(1)
      t.view.rerender(<></>)
      t.drawImage.mockClear()
      await t.live()
      expect(t.drawImage).not.toHaveBeenCalled()
      expect(childDraw).toHaveBeenCalledTimes(2)
      return
    }
    if (kind === 'open from card') {
      const focus = vi.spyOn(child, 'focus')
      act(() => openScreenInOwnWindow('host', 'Remote'))
      expect(focus).toHaveBeenCalledOnce()
      expect(window.kettu.screenWindows!.open).not.toHaveBeenCalled()
      return
    }
    if (kind === 'cancel restore') {
      act(() => useViewStore.setState({ main: { kind: 'remote-desktop-hub' } }))
      t.view.rerender(<ReturnPage dirty />)
      fireEvent.click(mini.getByRole('button', { name: 'Back to large window' }))
      expect(getUnsavedGuardSnapshot().pending).toBeTruthy()
      fireEvent.click(mini.getByRole('button', { name: 'Close remote desktop' }))
      await act(async () => {
        fireEvent.click(t.view.getByRole('button', { name: 'Don’t save' }))
      })
      expect(useViewStore.getState().main.kind).toBe('remote-desktop-hub')
      return
    }
    if (kind === 'close with settings') {
      act(() => useViewStore.setState((s) => ({ settings: { ...s.settings, open: true } })))
      fireEvent.click(mini.getByRole('button', { name: 'Close remote desktop' }))
      expect(useViewStore.getState().settings.open).toBe(true)
      expect(useViewStore.getState().main.kind).toBe('remote-desktop-hub')
      return
    }
    if (kind === 'resize') {
      Object.defineProperties(child, { innerWidth: { value: 500 }, innerHeight: { value: 200 } })
      act(() => {
        child.dispatchEvent(new Event('resize'))
      })
      expect(picture.parentElement!.style.width).toBe('400px')
      expect(picture.parentElement!.style.height).toBe('200px')
      return
    }
    if (kind.endsWith('close')) {
      fireEvent.click(mini.getByRole('button', { name: 'Close remote desktop' }))
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('closed')
      expect(t.opens).toHaveLength(1)
      return
    }
    if (kind === 'taken') t.change('view', other)
    if (kind === 'lost')
      act(() => t.emit({ type: 'error', error: { code: 'unavailable', message: 'Offline' } }))
    if (kind === 'reconnecting') act(() => t.emit({ type: 'phase', phase: 'connecting' }))
    if (kind === 'screen_locked' || kind === 'screen_saver_protected' || kind === 'permission_lost')
      act(() =>
        t.emit({ type: 'control', message: { type: 'notice', code: kind, message: 'Test' } }),
      )
    if (
      [
        'read only',
        'taken',
        'lost',
        'reconnecting',
        'screen_locked',
        'screen_saver_protected',
        'permission_lost',
      ].includes(kind)
    ) {
      expect(mini.queryByRole('button', { name: 'Control here' })).toBeNull()
      if (kind === 'screen_locked') expect(picture.parentElement!.hidden).toBe(true)
      expect(mini.getByRole('status').textContent).toBeTruthy()
      expect(mini.getByRole('status').textContent).not.toBe('Test')
    } else {
      await act(async () => {
        fireEvent.click(mini.getByRole('button', { name: 'Control here' }))
      })
      if (kind === 'paste' || kind === 'shared paste') {
        if (sharing)
          expect
            .soft(t.send.mock.calls.map(([m]) => m))
            .toContainEqual(expect.objectContaining({ type: 'clipboard', text: 'Local' }))
        t.send.mockClear()
        const keys = { code: 'KeyV', key: 'v', ctrlKey: !sharing, metaKey: sharing }
        expect(fireEvent.keyDown(picture, keys)).toBe(true)
        await act(async () => {
          fireEvent.paste(picture, { clipboardData: { getData: () => 'Pasted' } })
        })
        fireEvent.keyUp(picture, keys)
        expect(t.send.mock.calls.map(([m]) => m)).toEqual([
          sharing
            ? expect.objectContaining({ type: 'clipboard', text: 'Pasted', paste: true })
            : { type: 'input', event: { kind: 'text', text: 'Pasted' } },
        ])
        return
      }
      if (kind.endsWith('double click')) {
        clickPicture(picture)
        clickPicture(picture, 2)
        fireEvent.doubleClick(picture)
        expect(child.close).not.toHaveBeenCalled()
        const presses = t.send.mock.calls.flatMap(([m]) =>
          m.type === 'input' ? [[m.event.action, m.event.clicks]] : [],
        )
        expect(presses).toEqual(
          kind === 'counted double click'
            ? [
                ['down', 1],
                ['up', 1],
                ['down', 2],
                ['up', 2],
              ]
            : [
                ['down', undefined],
                ['up', undefined],
                ['down', undefined],
                ['up', undefined],
                ['doubleClick', undefined],
              ],
        )

        fireEvent.click(mini.getByRole('button', { name: 'Back to large window' }))
        expect(child.close).toHaveBeenCalledOnce()
        return
      }
      if (kind === 'wheel') {
        fireEvent.keyDown(picture, { code: 'ControlLeft', key: 'Control', ctrlKey: true })
        fireEvent.wheel(picture, { ctrlKey: true, deltaY: 40 })
        fireEvent.keyUp(picture, { code: 'ControlLeft', key: 'Control' })
        expect(t.send).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'input',
            event: expect.objectContaining({ kind: 'wheel' }),
          }),
        )
        return
      }
      press()
      expect(t.send.mock.calls.some(([m]) => m.type === 'input')).toBe(true)
      if (kind === 'switch focus') {
        t.send.mockClear()
        act(() => mini.getByRole('button', { name: 'Read-only' }).focus())
        expect(t.send).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'input',
            event: expect.objectContaining({ code: 'ArrowLeft', action: 'up' }),
          }),
        )
        return
      }
      act(() => {
        child.dispatchEvent(new Event('blur'))
      })
      t.send.mockClear()
      press()
      expect(t.send).not.toHaveBeenCalled()
      act(() => {
        child.dispatchEvent(new Event('focus'))
      })
      press()
      expect(t.send.mock.calls.some(([m]) => m.type === 'input')).toBe(true)
      fireEvent.click(mini.getByRole('button', { name: 'Read-only' }))
    }
    expect(t.modes()).toEqual([])
    if (kind === 'main') fireEvent.click(t.view.getByRole('button', { name: 'Bring back' }))
    else if (kind === 'standalone') fireEvent.doubleClick(picture)
    else fireEvent.click(mini.getByRole('button', { name: 'Back to large window' }))
    expect(child.close).toHaveBeenCalledOnce()
    if (!stand) expect(window.kettu.screenWindows!.showMain).toHaveBeenCalledOnce()
    expect(t.opens).toHaveLength(1)
    if (kind !== 'lost' && kind !== 'reconnecting')
      expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
        viewerId: before.viewerId,
        mode: kind === 'taken' ? 'view' : mode,
        quality: before.quality,
        routeKind: before.routeKind,
      })
    if (kind === 'main' || kind === 'standalone' || kind === 'fullscreen') {
      const stage = t.view.container.querySelector('.k-rd-stage')!
      const key = () => fireEvent.keyDown(stage, { code: 'ArrowRight', key: 'ArrowRight' })
      t.send.mockClear()
      key()
      expect(t.send.mock.calls.filter(([m]) => m.type === 'input')).toEqual([])
      await t.live()
      key()
      expect(t.send.mock.calls.filter(([m]) => m.type === 'input')).toHaveLength(1)
      expect(t.modes()).toEqual([])
    }
    expect(bridge.close).not.toHaveBeenCalled()
  } finally {
    if (kind.endsWith('watchdog')) vi.useRealTimers()
    if (original) Object.defineProperty(document, 'fullscreenElement', original)
    else Reflect.deleteProperty(document, 'fullscreenElement')
    if (originalExit) Object.defineProperty(document, 'exitFullscreen', originalExit)
    else Reflect.deleteProperty(document, 'exitFullscreen')
    act(() => {
      child.dispatchEvent(new Event('pagehide'))
    })
  }
})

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
