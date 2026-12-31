import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { RemoteDesktopPage } from '@renderer/features/remote-desktop/remote-desktop-page'
import { ScreenRoot } from '@renderer/features/screen-window/screen-root'
import { MotionGlobalConfig } from 'motion/react'
import { Window as TestWindow } from 'happy-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  RemoteDesktopControllerInfo,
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
const page = (
  <TooltipProvider>
    <RemoteDesktopViewer hostId="host" name="Remote" routeKind="lan-direct" />
  </TooltipProvider>
)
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
  const update = (value: typeof computer) =>
    useThreadsStore.setState({
      replicas: {
        running: { state: { session: { computer: value }, order: [], byId: {} } },
      } as never,
    })
  update(computer)
  let emit!: (message: RemoteDesktopViewerInbound) => void
  const send = vi.fn()
  const opens: (string | undefined)[] = []
  const command = vi.spyOn(hostApi, 'host').mockResolvedValue(undefined)
  resetRemoteDesktopSessionsForTest({
    openBinaryViewer: (_, params) => {
      opens.push(params?.mode)
      return {
        send,
        close() {},
        onMessage(listener) {
          emit = listener
          return () => {}
        },
      }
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
  const ready = (
    mode: 'view' | 'control',
    activeController: RemoteDesktopControllerInfo | null = null,
    agentOperator?: typeof scout,
  ) =>
    act(() =>
      emit({
        type: 'control',
        message: {
          type: 'session.ready',
          mode,
          viewerId: 'v',
          activeController,
          agentOperator,
          codec: 'jpeg',
          hardware: false,
          width: 300,
          height: 150,
          displays: [],
          activeDisplayIndex: 0,
        },
      }),
    )
  const change = (
    mode: 'view' | 'control',
    activeController: RemoteDesktopControllerInfo | null = null,
  ) =>
    act(() =>
      emit({
        type: 'control',
        message: { type: 'mode.changed', viewerId: 'v', mode, activeController },
      }),
    )
  const dock = (hostId = 'host', withPane = false) =>
    view.rerender(
      <TooltipProvider>
        {withPane && <ComputerPane panel="running" />}
        <SessionLiveDock
          sessionId="running"
          agentId="codex"
          hostId={null}
          computerView={{ ...computer, remoteHost: { ...computer.remoteHost, hostId } }}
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
  const live = () =>
    act(async () => {
      emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
      emit({
        type: 'video',
        packet: {
          kind: 'jpeg',
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: false,
          seq: 1,
          timestampUs: 1,
          width: 300,
          height: 150,
          payload: new Uint8Array([255, 216, 255, 217]),
        },
      })
    })
  return {
    view,
    setControl: (control: 'agent' | 'you' | 'asks') =>
      act(() =>
        update({
          ...computer,
          control: control === 'asks' ? 'agent' : control,
          ask: control === 'asks' ? { id: 2, step: 'other', target: null, reason: 'Help' } : null,
        }),
      ),
    input: () => {
      fireEvent.keyDown(canvas(), { code: 'ArrowLeft', key: 'ArrowLeft' })
      expect(send.mock.calls.map(([msg]) => msg)).toContainEqual(
        expect.objectContaining({
          type: 'input',
          event: expect.objectContaining({ kind: 'key', code: 'ArrowLeft' }),
        }),
      )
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
    send,
    emit: (message: RemoteDesktopViewerInbound) => emit(message),
    drawImage,
    getContext,
  }
}

it('moves the Computer pointer and thumbnail to the new canvas after retry', async () => {
  const { view, canvas, live, emit, drawImage, getContext } = mountPane('you')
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
      const t = mountPane(kind)
      t.ready('control')
      await t.live()
      t.change('view', kind === 'asks' ? other : null)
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
      fireEvent.click(t.view.getAllByRole('button', { name: 'Take over' })[0]!)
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
    const t = mountPane(scenario === 'Done' ? 'asks' : 'you')
    t.ready('control')
    await t.live()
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

it('asks only once when an idle agent pane switches to you', async () => {
  const t = mountPane('agent')
  t.ready('view')
  await t.live()
  expect(t.opens).toEqual(['view'])
  expect(t.modes()).toEqual([])
  t.setControl('you')
  await t.live()
  t.view.rerender(<></>)
  t.view.rerender(pane)
  expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
})

const ownAgent = { ...scout, sourceSessionId: 'running' }
const agentHolder = { ...other, viewerId: 'agent', callerKind: 'agent' as const }
const myself = { ...other, viewerId: 'v' }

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

it.each(['error', 'expiry'])('reopens a self-controlled pane after %s', async (reason) => {
  vi.useFakeTimers()
  try {
    const t = mountPane('you')
    t.ready('control', myself)
    await t.live()
    if (reason === 'error') {
      act(() => t.emit({ type: 'error', error: { code: 'unavailable', message: 'Lost' } }))
      fireEvent.click(t.view.getByText('Try again'))
    } else {
      t.view.rerender(<></>)
      act(() => vi.advanceTimersByTime(60001))
      t.view.rerender(pane)
    }
    expect(t.opens).toEqual(['control', 'control'])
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
function windowBridge(standalone = false) {
  let update!: (list: ScreenWindowState[]) => void
  let back!: () => void
  let signal: ((intent: { id: string; cancel: boolean }) => void) | undefined
  const close = vi.fn()
  const current = (watchOnly?: ScreenHandover['watchOnly']) =>
    update([{ ...target, taken: true, watchOnly }])
  const screenWindows = {
    showMain: vi.fn(),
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
      smallScreen: { value: async () => 'app-small' },
    }),
  })
  initScreenWindows()
  return { current, close, back: () => back(), closed: () => update([]) }
}

it.each(['Hand back', 'Done', 'owner', 'failed'] as const)(
  'keeps the hand-back local to the controlling window: %s',
  async (kind) => {
    const t = mountPane(kind === 'Done' ? 'asks' : 'you')
    t.ready('control', myself)
    await t.live()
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
    second.resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => ({
        send() {},
        close() {},
        onMessage(cb) {
          emit = cb
          return () => {}
        },
      }),
      request: vi.fn().mockResolvedValue(idle),
    })
    const separate = render(
      <WindowTips>
        <ScreenRoot target={target} />
      </WindowTips>,
    )
    try {
      act(() => {
        emit({
          type: 'control',
          message: {
            type: 'session.ready',
            viewerId: 'second',
            mode: 'control',
            activeController: { ...myself, viewerId: 'second' },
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
    act(() => bridge.current(clear ? 'user' : undefined))
    const giveBack = () =>
      act(() =>
        takeScreenBack(
          clear ? { ...target, mode: 'view', watchOnly: 'user', replaces: undefined } : target,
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
      act(() => bridge.current(choice))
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
  'fullscreen',
  'read only',
  'close',
  'taken',
  'lost',
  'reconnecting',
  'screen_locked',
  'screen_saver_protected',
] as const)('uses the original desktop connection in a small window: %s', async (kind) => {
  const bridge = windowBridge(kind.startsWith('standalone'))
  const stop = vi.fn()
  const capture = vi.fn(() => stop)
  if (kind === 'fullscreen') {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(window.kettu, 'remoteDesktop', {
      value: Object.create(originalApi.remoteDesktop, { systemKeys: { value: { capture } } }),
    })
  }
  const child = new TestWindow() as unknown as Window & typeof globalThis
  const move = vi.fn()
  Object.defineProperty(child, 'moveTo', { value: move })
  const open = vi.spyOn(window, 'open').mockReturnValue(child)
  vi.spyOn(child, 'close').mockImplementation(() => {})
  vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never)
  const original = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')
  const originalExit = Object.getOwnPropertyDescriptor(document, 'exitFullscreen')
  const full = (value: Element | null) => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value })
    fireEvent(document, new Event('fullscreenchange'))
  }
  const exit = vi.fn(async () => full(null))
  const stand = kind.startsWith('standalone')
  const mode = kind === 'read only' ? 'view' : 'control'
  const t = mountPane(
    'you',
    undefined,
    <TooltipProvider>
      {stand ? <ScreenRoot target={target} /> : <SmallWindowPage />}
    </TooltipProvider>,
  )
  try {
    if (!stand)
      act(() =>
        useViewStore.setState({
          main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
        }),
      )
    t.ready(mode, mode === 'control' ? myself : other)
    await t.live()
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
    await act(async () => {
      fireEvent.click(t.view.getByRole('button', { name: 'Shrink to a small window' }))
    })
    if (kind === 'fullscreen') {
      expect(exit).toHaveBeenCalledOnce()
      expect(stop).toHaveBeenCalledOnce()
    }
    expect(open).toHaveBeenCalledWith('about:blank', 'app-small')
    const mini = within(child.document.body)
    const picture = child.document.querySelector('canvas')!
    expect(picture).toBeTruthy()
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
    if (kind === 'screen_locked' || kind === 'screen_saver_protected')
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
      ].includes(kind)
    ) {
      expect(mini.queryByRole('button', { name: 'Control here' })).toBeNull()
      expect(mini.getByRole('status').textContent).toBeTruthy()
      expect(mini.getByRole('status').textContent).not.toBe('Test')
    } else {
      fireEvent.click(mini.getByRole('button', { name: 'Control here' }))
      press()
      expect(t.send.mock.calls.some(([m]) => m.type === 'input')).toBe(true)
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
    expect(bridge.close).not.toHaveBeenCalled()
  } finally {
    if (original) Object.defineProperty(document, 'fullscreenElement', original)
    else Reflect.deleteProperty(document, 'fullscreenElement')
    if (originalExit) Object.defineProperty(document, 'exitFullscreen', originalExit)
    else Reflect.deleteProperty(document, 'exitFullscreen')
    act(() => {
      child.dispatchEvent(new Event('pagehide'))
    })
  }
})
