import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { RemoteDesktopPage } from '@renderer/features/remote-desktop/remote-desktop-page'
import { ScreenRoot } from '@renderer/features/screen-window/screen-root'
import { MotionGlobalConfig } from 'motion/react'
import { Window as TestWindow } from 'happy-dom'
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
  dismissRemoteDesktopClipboardNotice,
  pruneRemoteDesktopSessions,
  reconnectRemoteDesktopSession,
  setRemoteDesktopDocumentHidden,
  resetRemoteDesktopSessionsForTest,
  setRemoteDesktopLastFrame,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { useHostsStore } from '@renderer/stores/hosts'
import { useThreadsStore } from '@renderer/stores/threads'
import type {
  DisplayAction,
  DisplayUpdate,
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
import { useViewStore, guardViewChange, openRemoteDesktop } from '@renderer/stores/view'
import { smallScreens, useScreenWindowsStore } from '@renderer/stores/screen-window-list'
import {
  initScreenWindows,
  openScreenInOwnWindow,
  moveScreenOut,
  receiveScreenWindows,
  takeScreenBack,
  resetScreenWindowsForTest,
} from '@renderer/stores/screen-windows'
import type { AppCommand } from '@shared/ipc'
import { useAppCommands } from '@renderer/app/commands'
import { seedStores, settle } from './fixtures'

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

function viewerLane(viewerId = 'v', activeDisplayIndex = 0) {
  let emit!: (message: RemoteDesktopViewerInbound) => void
  let rpc: ((event: RemoteDesktopEvent) => void) | undefined
  const screen = { viewerId, displays: [], activeDisplayIndex, width: 300, height: 150 }
  const send = vi.fn()
  const open = vi.fn(() => ({
    send,
    close() {},
    onMessage(listener: typeof emit) {
      emit = listener
      return () => {}
    },
  }))
  const ready = (
    mode: 'view' | 'control',
    activeController: RemoteDesktopControllerInfo | null = null,
    agentOperator?: typeof scout,
    clipboard: boolean | string = false,
    capabilities?: string[],
    displays: typeof twoDisplays = [],
  ) =>
    act(() =>
      emit({
        type: 'control',
        message: {
          type: 'session.ready',
          mode,
          ...screen,
          viewerId: typeof clipboard === 'string' ? clipboard : viewerId,
          activeController,
          agentOperator,
          codec: 'jpeg',
          hardware: false,
          displays,
          capabilities,
          clipboard: clipboard === true,
        },
      }),
    )
  const change = (
    mode: 'view' | 'control',
    activeController: RemoteDesktopControllerInfo | null = null,
  ) =>
    act(() => {
      const update = { viewerId, mode, activeController }
      if (rpc) rpc({ type: 'remoteDesktop.modeChanged', ...update })
      else emit({ type: 'control', message: { type: 'mode.changed', ...update } })
    })
  let seq = 0
  const frame = (displayIndex = activeDisplayIndex, timestampUs = 1) => {
    const packet = {
      kind: 'jpeg' as const,
      displayIndex,
      cursorIncluded: false,
      hardwareEncoded: false,
      seq: ++seq,
      timestampUs,
      width: 300,
      height: 150,
      payload: new Uint8Array([255, 216, 255, 217]),
    }
    if (rpc) rpc({ ...packet, type: 'remoteDesktop.frame', viewerId, data: packet.payload })
    else emit({ type: 'video', packet })
  }
  const live = (
    displayIndex = activeDisplayIndex,
    line?: string,
    timestampUs = 1,
    announce = true,
  ) =>
    act(async () => {
      if (!rpc && announce)
        emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct', viewerId: line })
      frame(displayIndex, timestampUs)
    })
  return {
    open,
    screen,
    lastSeq: () => seq,
    usesRpc: () => !!rpc,
    subscribe(listener: (event: RemoteDesktopEvent) => void) {
      rpc = listener
      return () => {
        rpc = undefined
      }
    },
    ready,
    frame,
    change,
    modes: () =>
      send.mock.calls
        .map(([msg]) => msg)
        .filter((msg) => msg.type === 'session.setMode' || msg.type === 'session.takeOver'),
    live,
    send,
    emit: (message: RemoteDesktopViewerInbound) => emit(message),
  }
}

function mountPane(
  control: 'agent' | 'you' | 'asks',
  request = vi.fn().mockResolvedValue(idle),
  initial = pane,
  waitingHost = 'host',
) {
  applyLanguage('en')
  seedStores()
  const status = useHostsStore.getState().status!
  useHostsStore.setState({
    status: {
      ...status,
      hosts: [...status.hosts!, { ...status.hosts![0]!, id: 'host', name: 'Remote' }],
    },
  })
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
  const lane = viewerLane()
  const second = viewerLane('second')
  const opens: (string | undefined)[] = []
  const qualities: ScreenHandover['quality'][] = []
  const command = vi.spyOn(hostApi, 'host').mockResolvedValue(undefined)
  resetRemoteDesktopSessionsForTest({
    openBinaryViewer: (hostId, params) => {
      opens.push(params?.mode)
      qualities.push(params?.quality)
      return hostId === 'second' ? second.open() : lane.open()
    },
    subscribe: (_, listen) => lane.subscribe(listen),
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
      const inputs = lane.usesRpc()
        ? request.mock.calls
            .filter(([, method]) => method === 'remoteDesktop.input')
            .map(([, , p]) => p)
        : lane.send.mock.calls.map(([msg]) => msg).filter((m) => m.type === 'input')
      expect(inputs).toMatchObject(allowed ? [{ event: { kind: 'key', code: 'ArrowLeft' } }] : [])
    },
    legacy: (mode: 'view' | 'control' = 'view') => {
      request.mockResolvedValueOnce({
        ...lane.screen,
        mode,
        activeController: mode === 'control' ? myself : null,
        codec: 'jpeg',
      })
      return act(async () => lane.emit({ type: 'fallback-rpc', routeKind: 'lan-direct' }))
    },
    ...lane,
    canvas,
    opens,
    qualities,
    command,
    dock,
    request,
    secondLive: second.live,
    secondSend: second.send,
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

it.each(['owner', 'user'])(
  'only clears an owner choice on explicit pane takeover: %s',
  async (choice) => {
    const t = mountPane('agent', undefined, page)
    t.ready('control', myself)
    await t.live()
    if (choice === 'user') {
      await act(async () => {
        fireEvent.click(t.view.container.querySelector('.k-rd-bar-readonly')!)
      })
    }
    t.change('view')
    const selection = () => useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly
    expect(selection()).toBe(choice)
    t.view.rerender(pane)
    await t.live()
    t.send.mockClear()
    await act(async () => {
      fireEvent.click(t.view.getAllByRole('button', { name: 'Take over' })[0]!)
    })
    t.setControl('you')
    const kept = choice === 'user' ? 'user' : undefined
    expect(selection()).toBe(kept)
    expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
    t.change('control', myself)
    expect(selection()).toBe(kept)
    expect(t.modes()).toHaveLength(1)
    t.input()
  },
)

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
  await t.live(0, undefined, 1_000_000)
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
      // Even while the command is pending, a grant under owner read-only must go back.
      if (rpc)
        t.request.mockImplementation(async (_, method) =>
          method === 'remoteDesktop.setMode' ? { ...idle, mode: 'view' } : idle,
        )
      t.change('control', myself)
      t.change('view')
      if (rpc)
        expect(requests(t)).toMatchObject([['host', 'remoteDesktop.setMode', { mode: 'view' }]])
      else expect(t.modes()).toEqual([{ type: 'session.setMode', mode: 'view' }])
      t.request.mockClear()
      t.send.mockClear()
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
function windowBridge(standalone = false, smallScreen = async () => 'app-small') {
  let destination = target
  const open = vi.fn((next: ScreenHandover) => {
    destination = next
  })
  let update!: (list: ScreenWindowState[]) => void
  let lastFrame!: (frame: ScreenWindowLastFrame) => void
  let back!: () => void
  let receiveOwner: ((at: number) => void) | undefined
  let signal: ((intent: { id: string; cancel: boolean }) => void) | undefined
  const close = vi.fn()
  const current = (watchOnly?: ScreenHandover['watchOnly'], choiceAt?: number) =>
    update([{ ...destination, taken: true, watchOnly, choiceAt }])
  const screenWindows = {
    showMain: vi.fn(),
    focus: vi.fn(),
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
    onHostOnline: () => () => {},
    onOwner: (fn: (at: number) => void) => {
      receiveOwner = fn
      return () => {
        receiveOwner = undefined
      }
    },
    taken: standalone ? vi.fn() : current,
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
  const thumbnail = (dataUrl: string) =>
    lastFrame({ hostId: destination.hostId, requestId: destination.requestId, dataUrl })
  const extra = (watchOnly?: ScreenHandover['watchOnly'], choiceAt?: number) =>
    update([{ ...target, requestId: 'extra', taken: true, additional: true, watchOnly, choiceAt }])
  return {
    current,
    open,
    thumbnail,
    extra,
    screen,
    owner: (at: number) => receiveOwner?.(at),
    close,
    back: () => back(),
    closed: () => update([]),
  }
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
    const { open, ready, emit, change, send: sent } = viewerLane('second')
    const modes: (string | undefined)[] = []
    second.resetRemoteDesktopSessionsForTest({
      openBinaryViewer: (_, params) => {
        modes.push(params?.mode)
        return open()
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
      ready(watching ? 'view' : 'control', watching ? null : { ...myself, viewerId: 'second' })
      act(() => emit({ type: 'phase', phase: 'live', routeKind: 'direct', viewerId: 'second' }))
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
          change('control')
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
      const demote = () => change('view')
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
      if (kind === 'owner' || kind === 'failed') demote()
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

async function shrinkViewer(container: HTMLElement) {
  fireEvent.keyDown(container.querySelector('.k-rd-bar-windows')!, { key: 'ArrowDown' })
  if (vi.isFakeTimers())
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
  else await settle()
  const menu = within(container.ownerDocument.body)
  await act(async () => {
    fireEvent.click(menu.getByRole('menuitem', { name: 'Shrink to a small window' }))
  })
}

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
  'ten frames',
  'unpair while small',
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
  t.getContext.mockReturnValue({
    drawImage: t.drawImage,
    clearRect: t.clearRect,
    isContextLost: paneLost,
  } as never)
  vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return (
      this.ownerDocument === child.document
        ? { drawImage: childDraw }
        : { drawImage: t.drawImage, clearRect: t.clearRect, isContextLost: paneLost }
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
    await shrinkViewer(t.view.container)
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
        fireEvent.click(picture)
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
    fireEvent.pointerMove(picture, { pointerId: 1, screenX: 30, screenY: 40 })
    fireEvent.pointerUp(picture, { pointerId: 1, button: 0, screenX: 30, screenY: 40 })
    fireEvent.click(picture)
    expect(child.close).not.toHaveBeenCalled()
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
      expect(receiveLong()).toBeNull()
      if (kind === 'blur clipboard') {
        act(() => child.dispatchEvent(new Event('blur')))
        await receive(2)
        act(() => child.dispatchEvent(new Event('focus')))
      }
      if (kind === 'watch clipboard') {
        await receive(2)
        await act(async () => {
          fireEvent.paste(picture, { clipboardData: { getData: () => 'ignored' } })
        })
      }
      expect(clipboard.write).not.toHaveBeenCalled()
      expect(clipboard.read).not.toHaveBeenCalled()
      expect(t.send).not.toHaveBeenCalled()
      fireEvent.click(picture)
      await receive(3)
      expect(clipboard.write).not.toHaveBeenCalled()
      await t.live()
      await receive(4)
      expect(clipboard.write.mock.calls.at(-1)?.[0]).toBe('Remote 4')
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
        fireEvent.click(picture)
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
          expect(child.document.querySelector('header span')?.textContent).toBe(before.hostName)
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
    if (kind === 'ten frames') {
      vi.useFakeTimers()
      const start = performance.now() + 1000000
      const clock = vi.spyOn(performance, 'now').mockReturnValue(start)
      childDraw.mockClear()
      try {
        for (let i = 0; i < 50; i++) {
          clock.mockReturnValue(start + i * 20)
          await t.live(0, undefined, i * 20000 + 100)
        }
        expect(childDraw).toHaveBeenCalledTimes(10)
        expect(t.opens).toHaveLength(1)
      } finally {
        clock.mockRestore()
        vi.useRealTimers()
      }
      return
    }
    if (kind === 'mirror') {
      const clock = vi.spyOn(performance, 'now')
      clock.mockReturnValue(performance.now() + 200)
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
      clock.mockReturnValue(performance.now() + 200)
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
      fireEvent.click(picture)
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
    if (kind === 'unpair while small') {
      await act(async () => {
        pruneRemoteDesktopSessions([])
      })
      expect(child.close).toHaveBeenCalledOnce()
      expect(useRemoteDesktopSessionsStore.getState().byKey.host).toBeUndefined()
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
      if (kind !== 'read only' && kind !== 'taken') expect(picture.parentElement!.hidden).toBe(true)
      expect(mini.getByRole('status').textContent).toBeTruthy()
      expect(mini.getByRole('status').textContent).not.toBe('Test')
    } else {
      expect(mini.queryByRole('button', { name: 'Control here' })).toBeNull()
      expect(mini.getByText('Click to enlarge and interact')).toBeTruthy()
      if (kind === 'paste' || kind === 'shared paste') {
        const keys = { code: 'KeyV', key: 'v', ctrlKey: !sharing, metaKey: sharing }
        fireEvent.keyDown(picture, keys)
        fireEvent.paste(picture, { clipboardData: { getData: () => 'Pasted' } })
        fireEvent.keyUp(picture, keys)
        expect(clipboard.read).not.toHaveBeenCalled()
      }
      if (kind.endsWith('double click')) {
        clickPicture(picture)
        clickPicture(picture, 2)
        fireEvent.doubleClick(picture)
      }
      if (kind === 'wheel') {
        fireEvent.keyDown(picture, { code: 'ControlLeft', key: 'Control', ctrlKey: true })
        fireEvent.wheel(picture, { ctrlKey: true, deltaY: 40 })
        fireEvent.keyUp(picture, { code: 'ControlLeft', key: 'Control' })
      }
      if (kind === 'switch focus') {
        act(() => child.dispatchEvent(new Event('blur')))
        press()
        act(() => child.dispatchEvent(new Event('focus')))
      }
      press()
      expect(t.send).not.toHaveBeenCalled()
    }
    expect(t.modes()).toEqual([])
    if (kind === 'main') fireEvent.click(t.view.getByRole('button', { name: 'Bring back' }))
    else fireEvent.click(picture)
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

const twoDisplays = ['Built-in Display', 'Studio Display'].map((name, index) => ({
  index,
  id: index + 1,
  primary: index === 0,
  width: 300,
  height: 150,
  scaleFactor: 1,
  name,
}))

const sharedControl = ['session.controlFrom']

async function remainingScreen(single = false) {
  windowBridge()
  const { DisplayWindows } = await import('@shared/screen-window')
  let receive: ((update: DisplayUpdate) => void) | undefined
  const group = new DisplayWindows<string>((win, update) => {
    if (win === 'main') receive?.(update)
  })
  Object.defineProperty(window.kettu, 'displayWindows', {
    value: {
      send: (action: DisplayAction) => group.receive('main', action),
      subscribe(next: typeof receive) {
        receive = next
        return () => {
          receive = undefined
        }
      },
    },
  })
  const sibling = { ...myself, viewerId: 'a' }
  if (!single) group.receive('window', { type: 'state', hostId: 'host', viewerId: 'a', index: 1 })
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const t = mountPane('you', undefined, page)
  const session = () => useRemoteDesktopSessionsStore.getState().byKey.host!
  t.ready('view', single ? null : sibling, undefined, true, sharedControl, twoDisplays)
  act(() => t.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct', viewerId: 'v' }))
  expect(session().displayPeers).toEqual(single ? [] : ['a'])
  return {
    ...t,
    session,
    focus() {
      focus.mockReturnValue(true)
      fireEvent(window, new Event('focus'))
    },
    closeSibling() {
      act(() => group.forget('window'))
      expect(session().displayPeers).toEqual([])
    },
    click(element: Element = t.canvas()) {
      fireEvent.pointerDown(element, { button: 0, pointerId: 1 })
    },
  }
}

it.each(['unfocused', 'focused at close', 'phone intervened'])(
  'requests control once on the remaining screen picture: %s',
  async (kind) => {
    const t = await remainingScreen()
    await t.live()
    const handoff = { type: 'session.setMode', mode: 'control', from: 'a' }
    const before = kind === 'unfocused' ? [] : [handoff]
    if (kind !== 'unfocused') t.focus()
    expect(t.modes()).toEqual(before)
    if (kind === 'phone intervened') {
      t.change('view', other)
      t.click()
      expect(t.modes()).toEqual(before)
      t.change('view', null)
    } else t.closeSibling()
    t.change('view', null)
    t.focus()
    expect(t.modes()).toEqual(before)
    t.click(t.view.container.querySelector('.k-rd-tag-toggle')!)
    t.click(t.view.container.querySelector('.k-rd-stage')!)
    t.click(t.view.container.querySelector('.k-rd-host-name')!)
    expect(t.modes()).toEqual(before)
    t.click()
    expect(t.modes()).toStrictEqual([...before, { type: 'session.setMode', mode: 'control' }])
  },
)

it('does not request control again while the remaining screen holds it', async () => {
  const t = await remainingScreen()
  await t.live()
  t.closeSibling()
  t.change('view', myself)
  t.click()
  expect(t.modes()).toEqual([])
  t.change('control', null)
  t.canvas().setPointerCapture = vi.fn()
  t.click()
  expect(t.modes()).toEqual([])
})

it.each([
  'single window',
  'switched display',
  'reconnected',
  'before first frame',
  'owner',
  'user',
  'screen_locked',
  'permission_lost',
  'no_active_display',
] as const)('keeps a picture click read-only on the remaining screen: %s', async (kind) => {
  const t = await remainingScreen(kind === 'single window')
  if (kind !== 'before first frame') await t.live()
  t.closeSibling()
  t.change('view', null)
  if (kind === 'owner' || kind === 'user') {
    t.change('control', myself)
    if (kind === 'user') fireEvent.click(t.view.container.querySelector('.k-rd-bar-readonly')!)
    t.change('view', null)
  } else if (kind === 'switched display') {
    act(() =>
      t.emit({
        type: 'control',
        message: { type: 'displays.changed', activeDisplayIndex: 1, displays: twoDisplays },
      }),
    )
    await t.live(1, 'v', 2)
  } else if (kind === 'reconnected') {
    act(() => reconnectRemoteDesktopSession('host', 'Remote', { initialMode: 'view' }))
    t.ready('view', null, undefined, true, sharedControl, twoDisplays)
    await t.live(0, 'v', 2)
  } else if (
    kind === 'screen_locked' ||
    kind === 'permission_lost' ||
    kind === 'no_active_display'
  ) {
    act(() =>
      t.emit({
        type: 'control',
        message: { type: 'notice', code: kind, message: '', afterSeq: t.lastSeq() - 1 },
      }),
    )
    if (kind === 'screen_locked') expect(t.session().locked).toBe('pictured')
    else expect(t.session().notice?.code).toBe(kind)
    if (kind === 'no_active_display') t.click(t.view.container.querySelector('.k-rd-overlay')!)
  }
  expect(t.session()).toMatchObject({
    phase: 'live',
    mode: 'view',
    activeController: null,
    displayPeers: [],
    hasFirstFrame: kind !== 'before first frame',
  })
  expect(t.session().watchOnly).toBe(kind === 'owner' || kind === 'user' ? kind : undefined)
  t.focus()
  t.click()
  expect(t.modes()).toEqual(kind === 'user' ? [{ type: 'session.setMode', mode: 'view' }] : [])
})

const displayChanges = [
  'declined without a holder',
  'lock and route',
  'resume owner',
  'reconnect owner',
  'reconnect before owner',
  'handoff after owner',
  'handoff before owner',
  'handoff across owner',
  'handoff paused after owner',
  'pane takeover with old owner',
  'pane takeover with newer owner',
  'dock takeover with old owner',
  'dock takeover with newer owner',
  ...['pane', 'connecting pane', 'dock'].flatMap((source) =>
    [
      'new before reply',
      'new after reply',
      'new after grant',
      'old before reply',
      'old after reply',
      'equal before reply',
      'equal after reply',
    ].map((order) => source + ' takeover with owner timing: ' + order),
  ),
  'return A first',
  'return B first',
  'hidden',
  'agent',
  'owner watch',
  'user watch',
  'small watch',
]
it.each(['clicks', 'old host', 'declined', 'small', 'paused', ...displayChanges])(
  'follows clicks between two real viewers: %s',
  async (kind) => {
    const bridge = windowBridge(true)
    const { DisplayWindows } = await import('@shared/screen-window')
    const updates = new Map<string, (update: DisplayUpdate) => void>()
    let delayed: DisplayUpdate | undefined
    const group = new DisplayWindows<string>((win, update) => {
      if (kind === 'paused' && win === 'window') delayed = update
      else updates.get(win)?.(update)
    })
    const connect = (win: string) => {
      const api = {
        send: (action: DisplayAction) => {
          if (action.type === 'owner' && win === 'main') bridge.owner(action.choiceAt)
          else group.receive(win, action)
        },
        subscribe: (next: (update: DisplayUpdate) => void) => {
          updates.set(win, next)
          return () => {
            updates.delete(win)
          }
        },
      }
      Object.defineProperty(window.kettu, 'displayWindows', { configurable: true, value: api })
    }
    const write = vi.fn().mockResolvedValue(undefined)
    const read = vi.fn().mockResolvedValue({ kind: 'text', text: 'local' })
    Object.defineProperty(window.kettu, 'remoteDesktop', {
      value: Object.create(originalApi.remoteDesktop, { clipboard: { value: { read, write } } }),
    })
    let focus = 'main'
    const quick = kind.startsWith('return ') || kind === 'hidden'
    const handoff = kind.startsWith('handoff ')
    const takeover = kind.includes('takeover with')
    const otherWindow =
      quick || handoff || takeover || kind === 'clicks' || kind === 'lock and route'
        ? (new TestWindow() as unknown as Window & typeof globalThis)
        : null
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focus === 'main')
    if (otherWindow) {
      vi.spyOn(otherWindow.document, 'hasFocus').mockImplementation(() => focus === 'window')
      vi.spyOn(otherWindow.HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage: vi.fn(),
      } as never)
    }
    const small = kind.startsWith('small')
    const agent = kind === 'agent' ? { ...other, callerKind: 'agent' as const } : undefined
    connect('main')
    const stand = (
      <TooltipProvider>
        <ScreenRoot target={target} />
      </TooltipProvider>
    )
    const t = mountPane(takeover ? 'agent' : 'you', undefined, small ? stand : page)
    t.ready(
      agent ? 'view' : 'control',
      agent ?? myself,
      agent && scout,
      true,
      sharedControl,
      twoDisplays,
    )
    await t.live(0, 'v')
    await act(async () => {
      fireEvent(window, new Event('focus'))
    })
    const first = t.view.container.querySelector('.k-rd-stage')!
    const child = small ? (new TestWindow() as unknown as Window & typeof globalThis) : null
    if (child) {
      vi.spyOn(window, 'open').mockReturnValue(child)
      vi.spyOn(child, 'close').mockImplementation(() => {})
      vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage: vi.fn(),
      } as never)
      await shrinkViewer(t.view.container)
      await t.live()
      expect(child.document.querySelector('canvas')).toBeTruthy()
    } else if (kind === 'paused' || kind === 'resume owner') {
      t.view.rerender(<></>)
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('paused')
    }
    vi.resetModules()
    const otherSessions = await import('@renderer/stores/remote-desktop-sessions')
    const { ScreenRoot: Display } = await import('@renderer/features/screen-window/screen-root')
    const { TooltipProvider: Tips } = await import('@renderer/components/ui/tooltip')
    const fixtures = await import('./fixtures')
    fixtures.seedStores()
    focus = kind.endsWith('watch') || takeover ? 'none' : 'window'
    const reports = vi.fn(bridge.extra)
    if (takeover) reports.mockImplementation(() => {})
    if (!small) bridge.screen.taken = reports
    connect('window')
    const lane = viewerLane('second', 1)
    const { open, send, ready, live, change: changed, modes } = lane
    otherSessions.resetRemoteDesktopSessionsForTest({
      openBinaryViewer: open,
      supportsWebCodecs: () => false,
    })
    const view = render(
      <Tips>
        <Display
          target={{
            ...target,
            mode: 'view',
            replaces: undefined,
            displayIndex: 1,
            additional: true,
          }}
        />
      </Tips>,
      otherWindow
        ? {
            container: otherWindow.document.body.appendChild(
              otherWindow.document.createElement('div'),
            ),
          }
        : undefined,
    )
    const second = view.container.querySelector('.k-rd-stage')!
    const peer = { ...myself, viewerId: 'new-line' }
    const click = (stage: Element) => fireEvent.pointerDown(stage, { button: 0, pointerId: 1 })
    const noWarning = () => {
      for (const el of [t.view.container, view.container]) {
        expect(el.querySelector('.k-rd-tag')).toBeNull()
        expect(el.textContent).not.toContain('Other is controlling')
        expect(el.textContent).not.toContain('Take over')
      }
    }
    const request = (from: string) => ({ type: 'session.setMode', mode: 'control', from })
    try {
      expect(open).toHaveBeenCalledWith(
        'host',
        expect.objectContaining({ displayIndex: 1, mode: 'view' }),
      )
      ready(
        'view',
        agent ?? myself,
        agent && scout,
        true,
        kind === 'old host' ? [] : sharedControl,
        twoDisplays,
      )
      await live(1, 'new-line')
      if (delayed) {
        noWarning()
        expect(modes()).toEqual([])
        act(() => updates.get('window')!(delayed!))
      }
      expect(view.container.querySelector('.k-rd-host-name')?.textContent).toBe(target.hostName)
      expect(document.title).toBe(target.hostName + ' — Studio Display')
      expect(otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host?.hasFirstFrame).toBe(
        true,
      )
      const toggle = async (stage: Element) =>
        act(async () => {
          fireEvent.click(stage.closest('.k-rd-page')!.querySelector('.k-rd-bar-readonly')!)
        })
      if (agent) {
        click(second)
        expect(modes()).toEqual([])
        await act(async () => {
          fireEvent.click(within(t.view.container).getByRole('button', { name: 'Take over' }))
        })
        t.change('control', myself)
        changed('view', myself)
        click(second)
        click(second)
        expect(modes()).toEqual([request('v')])
        return
      }
      if (takeover) {
        const session = () => useRemoteDesktopSessionsStore.getState().byKey.host!
        const dock = kind.startsWith('dock')
        const clickTakeover = () => {
          const reply = Promise.withResolvers<void>()
          t.command.mockReturnValueOnce(reply.promise)
          if (dock) clickDockTakeover(t)
          else
            fireEvent.click(
              within(t.view.container).getAllByRole('button', { name: 'Take over' })[0]!,
            )
          expect(t.command).toHaveBeenCalledExactlyOnceWith('computer.takeOver', {
            sessionId: 'running',
          })
          return reply
        }
        if (kind.includes('owner timing:')) {
          vi.useFakeTimers()
          const advance = (ms = 10) =>
            act(() => {
              vi.advanceTimersByTime(ms)
            })
          const connecting = kind.startsWith('connecting')
          const old = kind.includes('timing: old')
          const equal = kind.includes('timing: equal')
          const before = kind.endsWith('before reply')
          const afterGrant = kind.endsWith('after grant')
          // Keep the host's holder changes in order. Only delay B's window report.
          const demoteB = () => {
            connect('window')
            changed('control', peer)
            if (!connecting || old) t.change('view', peer)
            changed('view')
            if (!connecting || old) t.change('view')
            connect('main')
          }
          advance()
          if (old) {
            click(second)
            expect(modes()).toEqual([request('v')])
            demoteB()
            expect(session().watchOnly).toBeUndefined()
          } else {
            connect('main')
            t.change('view')
            changed('view')
            expect(session().watchOnly).toBe('owner')
            advance()
            connect('window')
            await toggle(second)
            expect(modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
            connect('main')
          }
          if (connecting) {
            t.view.rerender(<></>)
            advance(60001)
            t.view.rerender(pane)
            expect(t.opens).toEqual(['control', 'view'])
          } else {
            if (dock) t.dock('host', true)
            else t.view.rerender(pane)
            await t.live(0, 'v')
          }
          advance()
          const previous = session().choiceAt
          const clicked = performance.timeOrigin + performance.now()
          const reply = clickTakeover()
          expect(session().choiceAt).toBe(previous)
          if (!old) {
            if (!equal) advance()
            demoteB()
          }
          const [watch, at] = reports.mock.lastCall!
          expect(watch).toBe('owner')
          if (old) expect(at).toBeLessThan(clicked)
          else expect(at).toBe(clicked + (equal ? 0 : 10))
          const deliver = () => act(() => bridge.extra(watch, at))
          if (before) {
            deliver()
            expect(session()).toMatchObject({ watchOnly: 'owner', choiceAt: at })
          }
          expect(t.modes()).toEqual([])
          t.input(false)
          advance()
          await act(async () => reply.resolve())
          t.setControl('you')
          if (connecting) {
            t.ready('view', null, undefined, true, sharedControl, twoDisplays)
            await t.live(0, 'again')
          }
          const control = { type: 'session.setMode', mode: 'control' }
          const cancelled = before && !old
          expect(t.modes()).toEqual(cancelled ? [] : [control])
          expect(session().choiceAt).toBe(cancelled ? at : clicked)
          t.input(false)
          if (!before && !afterGrant) deliver()
          if (!cancelled) t.change('control', myself)
          if (afterGrant) deliver()
          t.input(old)
          expect(session().mode).toBe(old ? 'control' : 'view')
          expect(session().watchOnly).toBe(old ? undefined : 'owner')
          expect(session().choiceAt).toBe(old ? clicked : at)
          expect(t.modes()).toEqual(
            cancelled ? [] : old ? [control] : [control, { type: 'session.setMode', mode: 'view' }],
          )
          return
        }
        const newer = kind.endsWith('newer owner')
        connect('main')
        t.change('view')
        changed('view')
        const original = session().choiceAt!
        expect(reports.mock.lastCall).toEqual(['owner', original])
        if (dock) t.dock('host', true)
        else t.view.rerender(pane)
        await t.live(0, 'v')
        const reply = clickTakeover()
        expect(session()).toMatchObject({ watchOnly: 'owner', choiceAt: original })
        expect(t.modes()).toEqual([])
        await act(async () => reply.resolve())
        t.setControl('you')
        const control = { type: 'session.setMode', mode: 'control' }
        expect(t.modes()).toEqual([control])
        const clicked = session().choiceAt!
        expect(clicked).toBeGreaterThan(original)
        expect(session().watchOnly).toBeUndefined()
        t.input(false)
        // B reports the original choice or a later demotion while A awaits its grant.
        if (newer) {
          connect('window')
          await toggle(second)
          changed('control', peer)
          changed('view')
        }
        const [choice, at] = reports.mock.lastCall!
        expect(choice).toBe('owner')
        if (newer) expect(at).toBeGreaterThan(clicked)
        else expect(at).toBe(original)
        act(() => bridge.extra(choice, at))
        expect(session().choiceAt).toBe(newer ? at : clicked)
        expect(session().watchOnly).toBe(newer ? 'owner' : undefined)
        t.input(false)
        expect(t.modes()).toEqual([control])
        t.change('control', myself)
        t.input(!newer)
        expect(session().mode).toBe(newer ? 'view' : 'control')
        expect(session().choiceAt).toBe(newer ? at : clicked)
        expect(t.modes()).toEqual(
          newer ? [control, { type: 'session.setMode', mode: 'view' }] : [control],
        )
        return
      }
      if (kind.endsWith('watch')) {
        connect('main')
        if (kind === 'user watch') await toggle(first)
        t.change('view')
        connect('window')
        changed('view')
        expect(otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe(
          kind === 'user watch' ? undefined : 'owner',
        )
        await toggle(second)
        expect(modes()).toEqual([{ type: 'session.setMode', mode: 'control' }])
        changed('control', peer)
        t.change('view', peer)
        focus = 'main'
        fireEvent(window, new Event('focus'))
        const surface = child?.document.body ?? t.view.container
        expect(surface.textContent).not.toContain('Another device is in control')
        expect(surface.textContent).not.toContain('Take over')
        expect(surface.textContent).toContain('Read-only')
        expect(t.modes()).toEqual(
          kind === 'user watch' ? [{ type: 'session.setMode', mode: 'view' }] : [],
        )
        const before = t.modes().length
        if (child) {
          expect(within(surface).queryByRole('button', { name: 'Control here' })).toBeNull()
          expect(t.modes()).toHaveLength(before)
        } else {
          click(first)
          expect(t.modes()).toHaveLength(before)
          await toggle(first)
        }
        expect(t.modes().slice(before)).toEqual(child ? [] : [request('new-line')])
        t.change('view', other)
        changed('view', other)
        expect(surface.textContent).toContain(child ? 'Another device is in control' : 'Take over')
        expect(view.container.textContent).toContain('Take over')
        return
      }
      click(second)
      expect(t.modes()).toEqual([])
      if (kind === 'declined') changed('view', myself)
      if (kind === 'old host' || kind === 'declined') {
        expect(view.getByRole('button', { name: 'Take over' })).toBeTruthy()
        click(second)
        expect(modes()).toEqual(kind === 'old host' ? [] : [request('v')])
        return
      }
      noWarning()
      expect(modes()).toEqual([request('v')])
      if (kind === 'declined without a holder') {
        changed('view', null)
        fireEvent(window, new Event('focus'))
        expect(modes()).toEqual([request('v')])
        click(second.querySelector('canvas')!)
        expect(modes()).toEqual([request('v'), { type: 'session.setMode', mode: 'control' }])
        changed('control', peer)
        fireEvent.keyDown(second, { key: 'ArrowLeft', code: 'ArrowLeft' })
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'input' }))
        return
      }
      if (kind === 'lock and route') {
        t.change('view', peer)
        changed('control', peer)
        fireEvent.keyDown(second, { key: 'ArrowLeft', code: 'ArrowLeft' })
        const keys = (fn: typeof send) =>
          fn.mock.calls.flatMap(([m]) =>
            m.type === 'input' && m.event.kind === 'key' ? [m.event.action] : [],
          )
        expect(keys(send)).toEqual(['down'])
        const firstState = () => useRemoteDesktopSessionsStore.getState().byKey.host!
        const nextState = () => otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host!
        act(() => {
          lane.emit({ type: 'phase', phase: 'live', routeKind: 'p2p', viewerId: 'new-line' })
          lane.emit({
            type: 'control',
            message: {
              type: 'displays.changed',
              activeDisplayIndex: 1,
              displays: twoDisplays.map((d) => (d.index ? { ...d, width: 600, height: 300 } : d)),
            },
          })
        })
        expect(nextState().routeKind).toBe('p2p')
        expect(nextState().displays[1]?.width).toBe(600)
        expect(firstState().activeDisplayIndex).toBe(0)
        expect(firstState().routeKind).toBe('lan-direct')
        const lock = (source: Pick<typeof lane, 'emit' | 'lastSeq'>) =>
          source.emit({
            type: 'control',
            message: {
              type: 'notice',
              code: 'screen_locked',
              message: '',
              afterSeq: source.lastSeq(),
            },
          })
        act(() => {
          lock(t)
          lock(lane)
        })
        expect(firstState().locked).toBeTruthy()
        expect(nextState().locked).toBeTruthy()
        fireEvent.keyUp(first, { key: 'ArrowLeft', code: 'ArrowLeft' })
        expect(keys(t.send)).toEqual([])
        expect(keys(send)).toEqual(['down', 'up'])
        expect(modes()).toEqual([request('v')])
        return
      }
      const retry = kind.startsWith('reconnect ')
      if (kind === 'resume owner' || retry || handoff) {
        const session = () => useRemoteDesktopSessionsStore.getState().byKey.host!
        const inputs = () =>
          t.send.mock.calls.flatMap(([m]) => (m.type === 'input' ? [m.event.kind] : []))
        const attempt = () => {
          const stage = t.view.container.querySelector('.k-rd-stage')!
          const canvas = t.canvas()
          canvas.setPointerCapture = vi.fn()
          canvas.releasePointerCapture = vi.fn()
          const point = { button: 0, pointerId: 1, clientX: 25, clientY: 10 }
          fireEvent.pointerDown(canvas, point)
          fireEvent.mouseDown(canvas, { ...point, detail: 1 })
          fireEvent.pointerUp(canvas, point)
          fireEvent.keyDown(stage, { key: 'ArrowRight', code: 'ArrowRight' })
        }
        const returned = { type: 'session.setMode', mode: 'view' }
        const watching = () => {
          expect(session().watchOnly).toBe('owner')
          if (session().attached) {
            focus = 'main'
            fireEvent(window, new Event('focus'))
            attempt()
          }
          expect(inputs()).toEqual([])
          for (const message of t.modes()) expect(message).toEqual(returned)
          if (session().viewerId) expect(session().mode).toBe('view')
        }
        const firstFrame = async () => {
          await act(async () => t.frame())
          expect(session().hasFirstFrame).toBe(true)
          watching()
        }
        const remount = async () => {
          t.view.rerender(<></>)
          expect(session().phase).toBe('paused')
          await act(async () => t.view.rerender(page))
          watching()
          await firstFrame()
        }
        if (retry) {
          vi.useFakeTimers()
          act(() => t.emit({ type: 'closed', transportDropped: true }))
        } else t.change('view', peer)
        changed('control', peer)
        if (handoff) {
          // B learns about both switches while A's replies are still in flight.
          focus = 'main'
          click(first)
          expect(t.modes()).toEqual([request('new-line')])
          focus = 'window'
          click(second)
          changed('view', myself)
          expect(modes()).toEqual([request('v'), request('v')])
          changed('control', peer)
          t.send.mockClear()
          if (kind === 'handoff before owner' || kind === 'handoff across owner')
            t.change('control', myself)
          if (kind === 'handoff before owner') t.change('view', peer)
          if (kind === 'handoff paused after owner') t.view.rerender(<></>)
        }
        const retryFirst = kind === 'reconnect before owner'
        if (retryFirst) {
          await act(async () => vi.advanceTimersByTimeAsync(1))
          expect(t.opens).toEqual(['control', 'control'])
        }
        changed('view')
        watching()
        if (retry) {
          if (!retryFirst) await act(async () => vi.advanceTimersByTimeAsync(1))
          vi.useRealTimers()
          expect(t.opens).toEqual(['control', retryFirst ? 'control' : 'view'])
          watching()
          t.ready(
            retryFirst ? 'control' : 'view',
            retryFirst ? myself : null,
            undefined,
            true,
            sharedControl,
            twoDisplays,
          )
          watching()
          act(() =>
            t.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct', viewerId: 'again' }),
          )
          watching()
          await firstFrame()
        } else if (handoff && kind !== 'handoff before owner') {
          if (kind !== 'handoff across owner') {
            t.change('control', myself)
            watching()
            if (kind === 'handoff paused after owner') await remount()
          }
          t.change('view', peer)
          watching()
        }
        t.change('view')
        watching()
        await remount()
        const giveBack = retryFirst || (handoff && kind !== 'handoff before owner')
        expect(t.modes()).toEqual(giveBack ? [returned] : [])
        await toggle(t.view.container.querySelector('.k-rd-stage')!)
        const controlRequest = { type: 'session.setMode', mode: 'control' }
        const requests = [...(giveBack ? [returned] : []), controlRequest]
        expect(t.modes()).toEqual(requests)
        attempt()
        expect(inputs()).toEqual([])
        // Pausing now keeps display membership alive, so clicking the shared picture while still
        // awaiting grant also requests control until the host confirms it.
        const beforeGrant = retry ? requests : [...requests, controlRequest]
        expect(t.modes()).toEqual(beforeGrant)
        t.change('control', myself)
        attempt()
        expect(inputs()).toEqual(['mouseButton', 'mouseButton', 'key'])
        expect(t.modes()).toEqual(beforeGrant)
        return
      }
      if (quick) {
        if (otherWindow) fireEvent(otherWindow, new otherWindow.Event('blur'))
        focus = 'main'
        fireEvent(window, new Event('focus'))
        click(first)
        expect(t.modes()).toEqual([])
        if (kind === 'hidden') setRemoteDesktopDocumentHidden('host', true)
        if (kind === 'return B first') changed('control', peer)
        t.change('view', peer)
        if (kind !== 'return B first') changed('control', peer)
        if (kind === 'hidden') {
          expect(t.modes()).toEqual([])
          return
        }
        expect(t.modes()).toEqual([request('new-line')])
        t.change('control', myself)
        changed('view', myself)
        for (const el of [first, second])
          fireEvent.keyDown(el, { key: 'ArrowRight', code: 'ArrowRight' })
        const pressed = expect.objectContaining({
          type: 'input',
          event: expect.objectContaining({ code: 'ArrowRight' }),
        })
        expect(t.send).toHaveBeenCalledWith(pressed)
        expect(send).not.toHaveBeenCalledWith(pressed)
        focus = 'none'
        fireEvent(window, new Event('blur'))
        fireEvent.keyUp(second, { key: 'ArrowRight', code: 'ArrowRight' })
        const keyActions = (line: typeof send) =>
          line.mock.calls.flatMap(([message]) =>
            message.type === 'input' && message.event.code === 'ArrowRight'
              ? [message.event.action]
              : [],
          )
        expect(keyActions(t.send)).toEqual(['down', 'up'])
        expect(keyActions(send)).toEqual([])
        expect(modes()).toEqual([request('v')])
        return
      }
      if (kind !== 'clicks') {
        expect(group.find('host', 0)).toBe('main')
        expect(
          otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host?.displayPeers,
        ).toContain('v')
        t.change('view', peer)
        changed('control', peer)
        noWarning()
        expect(t.modes()).toEqual([])
        if (child) {
          expect(
            within(child.document.body).queryByRole('button', { name: 'Control here' }),
          ).toBeNull()
          fireEvent.keyDown(child.document.querySelector('canvas')!, { key: 'x', code: 'KeyX' })
          expect(t.modes()).toEqual([])
        }
        return
      }
      const offered = (fn: typeof send) =>
        fn.mock.calls.flatMap(([m]) => (m.type === 'clipboard' && !m.paste ? [m.text] : []))
      expect(offered(t.send)).toEqual(['local'])
      for (let i = 0; i < 5; i++) {
        read.mockResolvedValue({ kind: 'text', text: 'other' })
        if (i === 1) act(() => setRemoteDesktopDocumentHidden('host', true))
        focus = 'window'
        click(second)
        if (!i) {
          focus = 'none'
          fireEvent(window, new Event('blur'))
        }
        expect(modes()).toEqual(Array(i + 1).fill(request('v')))
        expect(t.modes()).toHaveLength(i)
        t.change('view', peer)
        noWarning()
        changed('control', peer)
        if (!i) {
          focus = 'window'
          fireEvent(window, new Event('focus'))
          fireEvent.keyDown(second, { key: 'ArrowLeft', code: 'ArrowLeft' })
          expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'input' }))
        }
        if (i === 1) act(() => setRemoteDesktopDocumentHidden('host', false))
        noWarning()
        if (!i)
          await act(async () => {
            for (const el of [first, second])
              fireEvent.paste(el.querySelector('textarea')!, {
                clipboardData: { getData: () => 'one paste' },
              })
          })
        read.mockResolvedValue({ kind: 'text', text: 'local' })
        expect(t.modes()).toHaveLength(i)
        if (!i) {
          focus = 'none'
          fireEvent(otherWindow!, new otherWindow!.Event('blur'))
        }
        focus = 'main'
        click(first)
        expect(t.modes()).toEqual(Array(i + 1).fill(request('new-line')))
        t.change('control', myself)
        noWarning()
        changed('view', myself)
        await act(async () => {})
        noWarning()
        if (!i) {
          fireEvent.keyUp(first, { key: 'ArrowLeft', code: 'ArrowLeft' })
          const keys = (fn: typeof send) =>
            fn.mock.calls.flatMap(([m]) =>
              m.type === 'input' && m.event.kind === 'key' ? [m.event.action] : [],
            )
          expect(keys(send)).toEqual(['down', 'up'])
          expect(keys(t.send)).toEqual([])
          expect(offered(send)).toEqual(['other'])
          expect(offered(t.send)).toEqual(['local', 'local'])
        }
      }
      expect(send.mock.calls.filter(([m]) => m.type === 'clipboard' && m.paste)).toHaveLength(1)
      expect(t.send.mock.calls.filter(([m]) => m.type === 'clipboard' && m.paste)).toHaveLength(0)
      t.change('view')
      changed('view')
      click(second)
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.watchOnly).toBe('owner')
      t.change('view', other)
      changed('view', other)
      for (const el of [t.view.container, view.container])
        expect(el.querySelector('.k-rd-tag')).toBeTruthy()
      click(first)
      click(second)
      expect(t.modes()).toHaveLength(5)
      expect(modes()).toHaveLength(5)
      expect(t.opens).toEqual(['control'])
      expect(open).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      view.unmount()
      otherSessions.resetRemoteDesktopSessionsForTest()
    }
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('live')
  },
)

it('keeps extra windows until the computer is unpaired', async () => {
  const bridge = windowBridge()
  const t = mountPane('you', undefined, page)
  t.ready('control', myself, undefined, true, sharedControl, twoDisplays)
  await t.live()
  act(() => bridge.extra())
  expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('live')
  expect(useScreenWindowsStore.getState().windows).toHaveLength(0)
  act(() => pruneRemoteDesktopSessions([{ id: 'host', connection: { state: 'offline' } }]))
  expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('live')
  expect(bridge.close).not.toHaveBeenCalled()
  act(() => pruneRemoteDesktopSessions([]))
  expect(useRemoteDesktopSessionsStore.getState().byKey.host).toBeUndefined()
  expect(bridge.close).toHaveBeenCalledWith('host', 'extra')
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
        await t.live(0, undefined, 3_001_000, false)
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
      await t.live(0, undefined, 4_000_000, false)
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
    await t.live(0, undefined, 2)
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.hasFirstFrame).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

it('moves both displays from the main page after the first has taken over and reuses the existing window', async () => {
  const bridge = windowBridge()
  const send = vi.fn()
  Object.defineProperty(window.kettu, 'displayWindows', {
    value: { send, subscribe: () => () => {} },
  })
  const t = mountPane('you', undefined, page)
  t.ready('control', myself, undefined, true, sharedControl, twoDisplays)
  await t.live()
  act(() => moveScreenOut('host', 1))
  await settle()
  expect(bridge.open).toHaveBeenCalledWith(
    expect.objectContaining({ displayIndex: 0, hostId: 'host' }),
  )
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'open' }))
  act(() => bridge.current())
  expect(send).toHaveBeenCalledWith({
    type: 'open',
    target: expect.objectContaining({
      hostId: 'host',
      displayIndex: 1,
      mode: 'view',
      replaces: undefined,
    }),
  })
  act(() => openRemoteDesktop('host', 'Remote'))
  expect(window.kettu.screenWindows!.focus).toHaveBeenCalledWith('host')
  expect(bridge.open).toHaveBeenCalledOnce()
})

function DirtySmallWindowPage({ dirty }: { dirty: boolean }) {
  useUnsavedGuard({ scope: 'main', dirty, name: 'Workflow', onSave: () => true })
  return (
    <TooltipProvider>
      <UnsavedGuardHost />
      <SmallWindowPage />
    </TooltipProvider>
  )
}

it.each(['page', 'hub', 'unsaved'] as const)(
  'returns the second screen after the first was shrunk to a small window (%s)',
  async (where) => {
    const bridge = windowBridge()
    const displaySend = vi.fn()
    Object.defineProperty(window.kettu, 'displayWindows', {
      value: { send: displaySend, subscribe: () => () => {} },
    })
    const child = new TestWindow() as unknown as Window & typeof globalThis
    vi.spyOn(window, 'open').mockReturnValue(child)
    const childClose = vi.spyOn(child, 'close').mockImplementation(() => {})
    const childDraw = vi.fn()
    const t = mountPane('you', undefined, <></>)
    t.getContext.mockReturnValue({
      drawImage: t.drawImage,
      clearRect: t.clearRect,
      isContextLost: () => false,
    } as never)
    vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return (
        this.ownerDocument === child.document
          ? { drawImage: childDraw }
          : { drawImage: t.drawImage, clearRect: t.clearRect, isContextLost: () => false }
      ) as never
    })
    try {
      const win1: ScreenWindowState = {
        hostId: 'host',
        hostName: 'Remote',
        requestId: 'win-1',
        taken: true,
      }
      const win2: ScreenWindowState = {
        hostId: 'host',
        hostName: 'Remote',
        requestId: 'win-2',
        taken: true,
        additional: true,
      }
      act(() => {
        useViewStore.setState({ main: { kind: 'remote-desktop-hub' } })
        receiveScreenWindows([win1, win2])
      })
      t.view.rerender(
        <TooltipProvider>
          <SmallWindowPage />
        </TooltipProvider>,
      )
      act(() =>
        takeScreenBack({
          ...target,
          requestId: 'win-1',
          displayIndex: 0,
        }),
      )
      expect(useScreenWindowsStore.getState().returning.host).toBeTruthy()
      expect(t.opens).toHaveLength(1)
      t.ready('control', myself, undefined, false, sharedControl, twoDisplays)
      await t.live(0)
      expect(bridge.close).toHaveBeenCalledExactlyOnceWith('host', 'win-1')
      act(() => receiveScreenWindows([win2]))
      expect(useScreenWindowsStore.getState().returning.host).toBeUndefined()

      await shrinkViewer(t.view.container)
      expect(smallScreens.getState().host).toBeTruthy()
      await t.live(0)
      if (where === 'hub') {
        act(() => useViewStore.setState({ main: { kind: 'remote-desktop-hub' } }))
      } else if (where === 'unsaved') {
        act(() => useViewStore.setState({ main: { kind: 'remote-desktop-hub' } }))
        t.view.rerender(<DirtySmallWindowPage dirty />)
      }
      displaySend.mockClear()
      bridge.close.mockClear()

      // Window 2 returns: main process promotes it, broadcasts windows, then sends show-screen.
      act(() => receiveScreenWindows([{ ...win2, additional: false }]))
      act(() =>
        takeScreenBack({
          ...target,
          requestId: 'win-2',
          displayIndex: 1,
          replaces: 'win-2-viewer',
        }),
      )

      expect(childClose).toHaveBeenCalledOnce()
      expect(smallScreens.getState().host).toBeUndefined()
      expect(displaySend).not.toHaveBeenCalledWith({ type: 'disconnect', hostId: 'host' })
      if (where === 'unsaved') {
        expect(getUnsavedGuardSnapshot().pending).toBeTruthy()
        expect(bridge.close).not.toHaveBeenCalled()
        await act(async () => {
          fireEvent.click(t.view.getByRole('button', { name: 'Don’t save' }))
        })
      }
      expect(useViewStore.getState().main).toMatchObject({
        kind: 'remote-desktop',
        hostId: 'host',
      })
      expect(t.opens).toHaveLength(2)
      t.screen.activeDisplayIndex = 1
      t.ready('control', myself, undefined, false, sharedControl, twoDisplays)
      await t.live(1)
      expect(bridge.close).toHaveBeenCalledExactlyOnceWith('host', 'win-2')
      act(() => receiveScreenWindows([]))
      expect(useScreenWindowsStore.getState().returning.host).toBeUndefined()
      expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
        phase: 'live',
        activeDisplayIndex: 1,
        hasFirstFrame: true,
      })
    } finally {
      act(() => {
        child.dispatchEvent(new Event('pagehide'))
      })
    }
  },
)

it('syncs removed root attributes and style element changes to an open small window', async () => {
  windowBridge()
  const child = new TestWindow() as unknown as Window & typeof globalThis
  vi.spyOn(window, 'open').mockReturnValue(child)
  vi.spyOn(child, 'close').mockImplementation(() => {})
  const childDraw = vi.fn()
  const t = mountPane(
    'you',
    undefined,
    <TooltipProvider>
      <SmallWindowPage />
    </TooltipProvider>,
  )
  t.getContext.mockReturnValue({
    drawImage: t.drawImage,
    clearRect: t.clearRect,
    isContextLost: () => false,
  } as never)
  vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return (
      this.ownerDocument === child.document
        ? { drawImage: childDraw }
        : { drawImage: t.drawImage, clearRect: t.clearRect, isContextLost: () => false }
    ) as never
  })

  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/small-sync-test.css'
  const tokenStyle = document.createElement('style')
  tokenStyle.setAttribute('data-kettu-theme-style', 'tokens')
  tokenStyle.textContent = ':root { --night: #111; }'
  const removableStyle = document.createElement('style')
  removableStyle.setAttribute('data-small-sync-temp', '1')
  removableStyle.textContent = '.tmp { opacity: 0.5; }'
  const addedStyle = document.createElement('style')
  addedStyle.setAttribute('data-kettu-theme-style', 'custom')
  addedStyle.textContent = '.k-rd-small { color: red; }'

  const savedAttrs = Array.from(document.documentElement.attributes, (a) => [a.name, a.value])
  document.documentElement.setAttribute('data-theme', 'dark')
  document.documentElement.setAttribute('data-installed-theme', '')
  document.documentElement.setAttribute('data-ui-size', 'large')
  document.documentElement.style.setProperty('--zoom', '1.1')
  document.head.append(link, tokenStyle, removableStyle)

  try {
    act(() =>
      useViewStore.setState({
        main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
      }),
    )
    t.ready('control', myself)
    await t.live()
    await shrinkViewer(t.view.container)
    await t.live()

    const initialLink = child.document.head.querySelector('link[href="/small-sync-test.css"]')
    expect(initialLink).toBeTruthy()
    expect(child.document.documentElement.hasAttribute('data-installed-theme')).toBe(true)
    expect(
      child.document.head.querySelector('style[data-kettu-theme-style="tokens"]')?.textContent,
    ).toBe(':root { --night: #111; }')
    expect(child.document.head.querySelector('style[data-small-sync-temp="1"]')).toBeTruthy()

    // Change theme, font size, colors, and style tags while the small window is open.
    document.documentElement.setAttribute('data-theme', 'light')
    document.documentElement.removeAttribute('data-installed-theme')
    document.documentElement.setAttribute('data-ui-size', 'compact')
    document.documentElement.style.setProperty('--zoom', '1')
    tokenStyle.textContent = ':root { --night: #222; }'
    removableStyle.remove()
    document.head.append(addedStyle)
    await settle()

    expect(child.document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(child.document.documentElement.hasAttribute('data-installed-theme')).toBe(false)
    expect(child.document.documentElement.getAttribute('data-ui-size')).toBe('compact')
    expect(child.document.documentElement.style.getPropertyValue('--zoom')).toBe('1')
    expect(child.document.head.querySelector('link[href="/small-sync-test.css"]')).toBe(initialLink)
    expect(
      child.document.head.querySelector('style[data-kettu-theme-style="tokens"]')?.textContent,
    ).toBe(':root { --night: #222; }')
    expect(child.document.head.querySelector('style[data-small-sync-temp="1"]')).toBeNull()
    expect(
      child.document.head.querySelector('style[data-kettu-theme-style="custom"]')?.textContent,
    ).toBe('.k-rd-small { color: red; }')

    // Closing disconnects observers cleanly.
    act(() => {
      child.dispatchEvent(new Event('pagehide'))
    })
    tokenStyle.textContent = ':root { --night: #333; }'
    await settle()
    expect(
      child.document.head.querySelector('style[data-kettu-theme-style="tokens"]')?.textContent,
    ).toBe(':root { --night: #222; }')
  } finally {
    act(() => {
      child.dispatchEvent(new Event('pagehide'))
    })
    link.remove()
    tokenStyle.remove()
    removableStyle.remove()
    addedStyle.remove()
    for (const attr of Array.from(document.documentElement.attributes)) {
      document.documentElement.removeAttribute(attr.name)
    }
    for (const [name, value] of savedAttrs) {
      document.documentElement.setAttribute(name, value)
    }
  }
})

it('keeps the main window display reserved while paused so another window cannot take it', async () => {
  windowBridge(true)
  const { DisplayWindows } = await import('@shared/screen-window')
  const updates = new Map<string, (update: DisplayUpdate) => void>()
  const group = new DisplayWindows<string>((win, update) => updates.get(win)?.(update))
  const showMain = vi.fn()
  const connect = (win: string) => {
    Object.defineProperty(window.kettu, 'displayWindows', {
      configurable: true,
      value: {
        select: async (hostId: string, index: number) => {
          const showing = group.find(hostId, index)
          if (showing && showing !== win) {
            if (showing === 'main') showMain()
            return false
          }
          return true
        },
        send: (action: DisplayAction) => group.receive(win, action),
        subscribe: (next: (update: DisplayUpdate) => void) => {
          updates.set(win, next)
          return () => {
            updates.delete(win)
          }
        },
      },
    })
  }
  connect('main')
  const t = mountPane('you', undefined, page)
  t.ready('control', myself, undefined, false, sharedControl, twoDisplays)
  await t.live(0, 'v')
  expect(group.find('host', 0)).toBe('main')

  // Main window leaves the Remote Desktop page (session pauses).
  t.view.rerender(<></>)
  expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('paused')
  expect(group.find('host', 0)).toBe('main')

  vi.resetModules()
  const otherSessions = await import('@renderer/stores/remote-desktop-sessions')
  const { ScreenRoot: Display } = await import('@renderer/features/screen-window/screen-root')
  const { TooltipProvider: Tips } = await import('@renderer/components/ui/tooltip')
  const fixtures = await import('./fixtures')
  fixtures.seedStores()
  connect('window')
  const lane = viewerLane('second', 1)
  otherSessions.resetRemoteDesktopSessionsForTest({
    openBinaryViewer: lane.open,
    supportsWebCodecs: () => false,
  })
  const second = render(
    <Tips>
      <Display
        target={{ ...target, additional: true, displayIndex: 1, mode: 'view', replaces: undefined }}
      />
    </Tips>,
  )
  try {
    lane.ready('view', myself, undefined, false, sharedControl, twoDisplays)
    await lane.live(1, 'second')
    expect(group.find('host', 1)).toBe('window')

    // Window 2 tries to select display 0 while main is paused: must be rejected.
    await act(async () => {
      await otherSessions.selectRemoteDesktopDisplay('host', 0)
    })
    expect(showMain).toHaveBeenCalledOnce()
    expect(lane.send).not.toHaveBeenCalledWith({ type: 'session.selectDisplay', displayIndex: 0 })
    expect(
      otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host?.activeDisplayIndex,
    ).toBe(1)

    // Main resumes: still on display 0, no overlap with window 2 on display 1.
    connect('main')
    t.view.rerender(page)
    await t.live(0, 'v', 2)
    expect(useRemoteDesktopSessionsStore.getState().byKey.host?.activeDisplayIndex).toBe(0)
    expect(
      otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host?.activeDisplayIndex,
    ).toBe(1)
  } finally {
    second.unmount()
    otherSessions.resetRemoteDesktopSessionsForTest()
  }
})

it('labels the main page button to enlarge when a standalone window is shrunk', () => {
  windowBridge()
  const askBack = vi.fn()
  Object.assign(window.kettu.screenWindows!, { askBack })
  const t = mountPane('you', undefined, <></>)
  act(() => {
    receiveScreenWindows([
      { hostId: 'host', hostName: 'Remote', requestId: 'win', taken: true, small: true },
    ])
  })
  t.view.rerender(
    <TooltipProvider>
      <RemoteDesktopPage hostId="host" hostName="Remote" />
    </TooltipProvider>,
  )
  expect(t.view.getByText('Watching in a small window')).toBeTruthy()
  expect(t.view.queryByRole('button', { name: 'Bring back' })).toBeNull()
  fireEvent.click(t.view.getByRole('button', { name: 'Back to large window' }))
  expect(askBack).toHaveBeenCalledExactlyOnceWith('host')
})

it.each(['paints on retry', 'stays waiting without disconnecting'] as const)(
  'retries keyframes for an unpainted sidebar mirror on a static desktop (%s)',
  async (scenario) => {
    windowBridge()
    const child = new TestWindow() as unknown as Window & typeof globalThis
    vi.spyOn(window, 'open').mockReturnValue(child)
    vi.spyOn(child, 'close').mockImplementation(() => {})
    const childDraw = vi.fn()
    const paneLost = vi.fn(() => false)
    const t = mountPane(
      'you',
      undefined,
      <TooltipProvider>
        <SmallWindowPage />
      </TooltipProvider>,
    )
    t.getContext.mockReturnValue({
      drawImage: t.drawImage,
      clearRect: t.clearRect,
      isContextLost: paneLost,
    } as never)
    vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return (
        this.ownerDocument === child.document
          ? { drawImage: childDraw }
          : { drawImage: t.drawImage, clearRect: t.clearRect, isContextLost: paneLost }
      ) as never
    })
    try {
      act(() =>
        useViewStore.setState({
          main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
        }),
      )
      t.ready('control', myself)
      await t.live()
      await shrinkViewer(t.view.container)
      await t.live()
      expect(useRemoteDesktopSessionsStore.getState().byKey.host?.hasFirstFrame).toBe(true)

      vi.useFakeTimers()
      t.send.mockClear()
      const keyframes = () =>
        t.send.mock.calls.filter(([m]) => m.type === 'video.requestKeyframe').length

      t.view.rerender(pane)
      expect(t.view.getByText('Waiting for first video frame…')).toBeTruthy()
      expect(keyframes()).toBe(1)

      // A frame that fails to draw onto the mirror canvas must not stop retries.
      paneLost.mockReturnValue(true)
      await t.live(0, undefined, 2)
      paneLost.mockReturnValue(false)
      expect(t.view.getByText('Waiting for first video frame…')).toBeTruthy()

      act(() => vi.advanceTimersByTime(1000))
      expect(keyframes()).toBe(2)

      if (scenario === 'paints on retry') {
        await t.live(0, undefined, 3)
        expect(t.view.queryByText('Waiting for first video frame…')).toBeNull()
        act(() => vi.advanceTimersByTime(5000))
        expect(keyframes()).toBe(2)
      } else {
        act(() => vi.advanceTimersByTime(1000))
        expect(keyframes()).toBe(3)
        act(() => vi.advanceTimersByTime(15000))
        expect(keyframes()).toBe(3)
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('live')
        expect(t.view.getByText('Waiting for first video frame…')).toBeTruthy()
      }
    } finally {
      vi.useRealTimers()
      act(() => {
        child.dispatchEvent(new Event('pagehide'))
      })
    }
  },
)

function MainWindowRoute({ dirty }: { dirty: boolean }) {
  useAppCommands()
  useUnsavedGuard({ scope: 'main', dirty, name: 'Draft', onSave: () => true })
  const main = useViewStore((s) => s.main)
  return (
    <TooltipProvider>
      <UnsavedGuardHost />
      {main.kind === 'remote-desktop' ? (
        <RemoteDesktopPage hostId={main.hostId} hostName={main.hostName} />
      ) : null}
    </TooltipProvider>
  )
}

it.each(['chat', 'hub', 'unsaved', 'same-page', 'small-window'] as const)(
  'opens the main window screen when another window picks its display (%s)',
  async (where) => {
    windowBridge(true)
    let sendCommand: ((command: AppCommand) => void) | undefined
    Object.defineProperty(window.kettu, 'app', {
      configurable: true,
      value: Object.create(originalApi.app, {
        onCommand: {
          value: (listener: (command: AppCommand) => void) => {
            sendCommand = listener
            return () => {
              if (sendCommand === listener) sendCommand = undefined
            }
          },
        },
      }),
    })
    const { DisplayWindows } = await import('@shared/screen-window')
    const updates = new Map<string, (update: DisplayUpdate) => void>()
    const group = new DisplayWindows<string>((win, update) => updates.get(win)?.(update))
    const openOnMain = (hostId: string) => sendCommand?.({ kind: 'open-remote-desktop', hostId })
    const connect = (win: string) => {
      Object.defineProperty(window.kettu, 'displayWindows', {
        configurable: true,
        value: {
          select: async (hostId: string, index: number) => {
            const showing = group.find(hostId, index)
            if (showing && showing !== win) {
              if (showing === 'main') openOnMain(hostId)
              return false
            }
            return true
          },
          send: (action: DisplayAction) => {
            if (action.type === 'open' && action.target.displayIndex !== undefined) {
              const showing = group.find(action.target.hostId, action.target.displayIndex)
              if (showing === 'main' && win !== 'main') openOnMain(action.target.hostId)
              return
            }
            group.receive(win, action)
          },
          subscribe: (next: (update: DisplayUpdate) => void) => {
            updates.set(win, next)
            return () => {
              updates.delete(win)
            }
          },
        },
      })
    }
    connect('main')
    const child = new TestWindow() as unknown as Window & typeof globalThis
    vi.spyOn(window, 'open').mockReturnValue(child)
    vi.spyOn(child, 'close').mockImplementation(() => {})
    const childFocus = vi.spyOn(child, 'focus').mockImplementation(() => {})
    const childDraw = vi.fn()
    act(() =>
      useViewStore.setState({
        main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
      }),
    )
    const t = mountPane('you', undefined, <MainWindowRoute dirty={where === 'unsaved'} />)
    t.getContext.mockReturnValue({
      drawImage: t.drawImage,
      clearRect: t.clearRect,
      isContextLost: () => false,
    } as never)
    vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return (
        this.ownerDocument === child.document
          ? { drawImage: childDraw }
          : { drawImage: t.drawImage, clearRect: t.clearRect, isContextLost: () => false }
      ) as never
    })
    let second: ReturnType<typeof render> | undefined
    let otherSessions: typeof import('@renderer/stores/remote-desktop-sessions') | undefined
    try {
      t.ready('control', myself, undefined, false, sharedControl, twoDisplays)
      await t.live(0, 'v')
      expect(t.opens).toHaveLength(1)
      expect(group.find('host', 0)).toBe('main')

      const chat = { kind: 'session', sessionId: 's1', projectPath: '/tmp/p' } as const
      if (where === 'chat' || where === 'unsaved') {
        act(() => useViewStore.setState({ main: chat }))
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('paused')
      } else if (where === 'hub') {
        act(() => useViewStore.setState({ main: { kind: 'remote-desktop-hub' } }))
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('paused')
      } else if (where === 'small-window') {
        await shrinkViewer(t.view.container)
        await t.live(0)
        expect(smallScreens.getState().host).toBeTruthy()
        act(() => useViewStore.setState({ main: chat }))
      }

      vi.resetModules()
      otherSessions = await import('@renderer/stores/remote-desktop-sessions')
      const { ScreenRoot: Display } = await import('@renderer/features/screen-window/screen-root')
      const { TooltipProvider: Tips } = await import('@renderer/components/ui/tooltip')
      const fixtures = await import('./fixtures')
      fixtures.seedStores()
      connect('window')
      const lane = viewerLane('second', 1)
      otherSessions.resetRemoteDesktopSessionsForTest({
        openBinaryViewer: lane.open,
        supportsWebCodecs: () => false,
      })
      second = render(
        <Tips>
          <Display
            target={{
              ...target,
              additional: true,
              displayIndex: 1,
              mode: 'view',
              replaces: undefined,
            }}
          />
        </Tips>,
      )
      lane.ready('view', myself, undefined, false, sharedControl, twoDisplays)
      await lane.live(1, 'second')
      expect(group.find('host', 1)).toBe('window')

      const showMain = window.kettu.screenWindows!.showMain as ReturnType<typeof vi.fn>
      showMain.mockClear()
      childFocus.mockClear()

      await act(async () => {
        await otherSessions!.selectRemoteDesktopDisplay('host', 0)
      })

      expect(lane.send).not.toHaveBeenCalledWith({ type: 'session.selectDisplay', displayIndex: 0 })
      expect(
        otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host?.activeDisplayIndex,
      ).toBe(1)

      if (where === 'chat' || where === 'hub') {
        expect(showMain).toHaveBeenCalledOnce()
        expect(useViewStore.getState().main).toEqual({
          kind: 'remote-desktop',
          hostId: 'host',
          hostName: 'Remote',
        })
        expect(t.opens).toHaveLength(1)
        await t.live(0, 'v', 2)
        expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
          phase: 'live',
          activeDisplayIndex: 0,
          hasFirstFrame: true,
        })
      } else if (where === 'unsaved') {
        expect(showMain).toHaveBeenCalledOnce()
        expect(getUnsavedGuardSnapshot().pending).toBeTruthy()
        expect(useViewStore.getState().main).toEqual(chat)
        await act(async () => {
          fireEvent.click(t.view.getByRole('button', { name: 'Cancel' }))
        })
        expect(getUnsavedGuardSnapshot().pending).toBeNull()
        expect(useViewStore.getState().main).toEqual(chat)
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('paused')
        expect(t.opens).toHaveLength(1)
        expect(
          otherSessions.useRemoteDesktopSessionsStore.getState().byKey.host?.activeDisplayIndex,
        ).toBe(1)
      } else if (where === 'same-page') {
        expect(showMain).toHaveBeenCalledOnce()
        expect(getUnsavedGuardSnapshot().pending).toBeNull()
        expect(useViewStore.getState().main).toEqual({
          kind: 'remote-desktop',
          hostId: 'host',
          hostName: 'Remote',
        })
        expect(t.opens).toHaveLength(1)
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('live')
      } else {
        expect(childFocus).toHaveBeenCalledOnce()
        expect(showMain).not.toHaveBeenCalled()
        expect(smallScreens.getState().host).toBeTruthy()
        expect(useViewStore.getState().main).toEqual(chat)
        expect(t.opens).toHaveLength(1)
      }
    } finally {
      second?.unmount()
      otherSessions?.resetRemoteDesktopSessionsForTest()
      act(() => {
        child.dispatchEvent(new Event('pagehide'))
      })
    }
  },
)

function openSmallWindowHarness() {
  windowBridge()
  const child = new TestWindow() as unknown as Window & typeof globalThis
  vi.spyOn(window, 'open').mockReturnValue(child)
  vi.spyOn(child, 'close').mockImplementation(() => {})
  const childDraw = vi.fn()
  const t = mountPane(
    'you',
    undefined,
    <TooltipProvider>
      <SmallWindowPage />
    </TooltipProvider>,
  )
  t.getContext.mockReturnValue({
    drawImage: t.drawImage,
    clearRect: t.clearRect,
    isContextLost: () => false,
  } as never)
  vi.spyOn(child.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return (
      this.ownerDocument === child.document
        ? { drawImage: childDraw }
        : { drawImage: t.drawImage, clearRect: t.clearRect, isContextLost: () => false }
    ) as never
  })
  return { t, child }
}

it('wakes a sleeping remote display from the side pane while a small window is open', async () => {
  const { t, child } = openSmallWindowHarness()
  const inputs = () =>
    t.send.mock.calls.flatMap(([m]) => (m.type === 'input' ? [m.event.kind] : []))
  const clickCanvas = (canvas: HTMLCanvasElement) => {
    canvas.setPointerCapture = vi.fn()
    canvas.releasePointerCapture = vi.fn()
    const point = { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 20, clientY: 15 }
    fireEvent.pointerDown(canvas, point)
    fireEvent.mouseDown(canvas, { ...point, detail: 1 })
    fireEvent.pointerUp(canvas, point)
  }
  try {
    act(() =>
      useViewStore.setState({
        main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
      }),
    )
    t.ready('control', myself)
    await t.live()
    await shrinkViewer(t.view.container)
    await t.live()

    t.change('view', agentHolder)
    t.setControl('agent')
    t.view.rerender(pane)
    await takePane(t)
    t.change('control', myself)

    // Side pane opens while unpainted and awake: must stay non-interactive.
    const mirror = t.canvas()
    expect(mirror.className).not.toContain('kp-cwin--interactive')
    t.send.mockClear()
    clickCanvas(mirror)
    expect(inputs()).toEqual([])

    // Paint the mirror, then put the remote display to sleep: side pane must stay interactive to wake.
    await t.live(0, undefined, 2)
    expect(mirror.className).toContain('kp-cwin--interactive')
    act(() => {
      t.emit({
        type: 'control',
        message: { type: 'notice', code: 'display_asleep', message: '' },
      })
    })
    expect(t.view.getByText(/Move the mouse/)).toBeTruthy()
    expect(mirror.className).toContain('kp-cwin--interactive')
    t.send.mockClear()
    clickCanvas(mirror)
    expect(inputs()).toEqual(['mouseButton'])
  } finally {
    act(() => {
      child.dispatchEvent(new Event('pagehide'))
    })
  }
})

it.each(['paints after unlock', 'retries up to three times after unlock'] as const)(
  'pauses side-pane mirror keyframe retries while an old host is locked and resumes on unlock (%s)',
  async (scenario) => {
    const { t, child } = openSmallWindowHarness()
    try {
      act(() =>
        useViewStore.setState({
          main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
        }),
      )
      t.ready('control', myself)
      await t.live()
      await shrinkViewer(t.view.container)
      await t.live()

      vi.useFakeTimers()
      const keyframes = () =>
        t.send.mock.calls.filter(([m]) => m.type === 'video.requestKeyframe').length

      act(() => {
        t.emit({
          type: 'control',
          message: { type: 'notice', code: 'screen_locked', message: '' },
        })
      })
      expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
        locked: 'dark',
        hasFirstFrame: true,
      })

      t.send.mockClear()
      t.view.rerender(pane)
      expect(keyframes()).toBe(0)
      act(() => vi.advanceTimersByTime(5000))
      expect(keyframes()).toBe(0)

      act(() => {
        t.emit({
          type: 'control',
          message: { type: 'notice', code: 'screen_unlocked', message: '' },
        })
      })
      expect(keyframes()).toBe(1)
      expect(t.view.getByText('Waiting for first video frame…')).toBeTruthy()

      if (scenario === 'paints after unlock') {
        await t.live(0, undefined, 2)
        expect(t.view.queryByText('Waiting for first video frame…')).toBeNull()
        act(() => vi.advanceTimersByTime(5000))
        expect(keyframes()).toBe(1)
      } else {
        act(() => vi.advanceTimersByTime(1000))
        expect(keyframes()).toBe(2)
        act(() => vi.advanceTimersByTime(1000))
        expect(keyframes()).toBe(3)
        act(() => vi.advanceTimersByTime(15000))
        expect(keyframes()).toBe(3)
        expect(useRemoteDesktopSessionsStore.getState().byKey.host?.phase).toBe('live')
        expect(t.view.getByText('Waiting for first video frame…')).toBeTruthy()
      }
    } finally {
      vi.useRealTimers()
      act(() => {
        child.dispatchEvent(new Event('pagehide'))
      })
    }
  },
)

it('stops side-pane mirror keyframe retries when the host locks half a second after opening', async () => {
  const { t, child } = openSmallWindowHarness()
  try {
    act(() =>
      useViewStore.setState({
        main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
      }),
    )
    t.ready('control', myself)
    await t.live()
    await shrinkViewer(t.view.container)
    await t.live()

    vi.useFakeTimers()
    const keyframes = () =>
      t.send.mock.calls.filter(([m]) => m.type === 'video.requestKeyframe').length

    t.send.mockClear()
    t.view.rerender(pane)
    expect(keyframes()).toBe(1)

    act(() => vi.advanceTimersByTime(500))
    act(() => {
      t.emit({
        type: 'control',
        message: { type: 'notice', code: 'screen_locked', message: '' },
      })
    })
    act(() => vi.advanceTimersByTime(5000))
    expect(keyframes()).toBe(1)

    act(() => {
      t.emit({
        type: 'control',
        message: { type: 'notice', code: 'screen_unlocked', message: '' },
      })
    })
    expect(keyframes()).toBe(2)
    await t.live(0, undefined, 2)
    act(() => vi.advanceTimersByTime(5000))
    expect(keyframes()).toBe(2)
  } finally {
    vi.useRealTimers()
    act(() => {
      child.dispatchEvent(new Event('pagehide'))
    })
  }
})

it.each(['pictured lock', 'dark lock'] as const)(
  'does not send extra keyframes when a numbered host locks and unlocks while a side-pane mirror is open (%s)',
  async (scenario) => {
    const { t, child } = openSmallWindowHarness()
    try {
      act(() =>
        useViewStore.setState({
          main: { kind: 'remote-desktop', hostId: 'host', hostName: 'Remote' },
        }),
      )
      t.ready('control', myself)
      await t.live()
      await shrinkViewer(t.view.container)
      await t.live(0, undefined, 2)

      vi.useFakeTimers()
      const keyframes = () =>
        t.send.mock.calls.filter(([m]) => m.type === 'video.requestKeyframe').length

      if (scenario === 'pictured lock') {
        t.view.rerender(pane)
        await t.live(0, undefined, 3)
        act(() => {
          t.emit({
            type: 'control',
            message: { type: 'notice', code: 'screen_locked', message: '', afterSeq: 3 },
          })
        })
        await t.live(0, undefined, 4)
        expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
          locked: 'pictured',
          hasFirstFrame: true,
        })
        t.send.mockClear()
        act(() => {
          t.emit({
            type: 'control',
            message: { type: 'notice', code: 'screen_unlocked', message: '' },
          })
        })
        expect(keyframes()).toBe(0)
      } else {
        act(() => {
          t.emit({
            type: 'control',
            message: { type: 'notice', code: 'screen_locked', message: '', afterSeq: 2 },
          })
        })
        expect(useRemoteDesktopSessionsStore.getState().byKey.host).toMatchObject({
          locked: 'dark',
          hasFirstFrame: false,
        })
        t.send.mockClear()
        t.view.rerender(pane)
        expect(keyframes()).toBe(0)
        act(() => vi.advanceTimersByTime(5000))
        expect(keyframes()).toBe(0)

        t.send.mockClear()
        act(() => {
          t.emit({
            type: 'control',
            message: { type: 'notice', code: 'screen_unlocked', message: '' },
          })
        })
        // Only recoverDisplay requests once; resumeMirror must not double-request.
        expect(keyframes()).toBe(1)
        await t.live(0, undefined, 3)
        act(() => vi.advanceTimersByTime(5000))
        expect(keyframes()).toBe(1)
      }
    } finally {
      vi.useRealTimers()
      act(() => {
        child.dispatchEvent(new Event('pagehide'))
      })
    }
  },
)
