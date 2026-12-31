import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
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
import { seedStores } from './fixtures'

MotionGlobalConfig.skipAnimations = true

afterEach(() => {
  cleanup()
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
function mountPane(control: 'agent' | 'you' | 'asks', request = vi.fn().mockResolvedValue(idle)) {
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
  const view = render(pane)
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
