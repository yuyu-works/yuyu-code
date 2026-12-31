import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RemoteDesktopViewerInbound } from '@shared/remote-desktop'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ComputerPane from '@renderer/features/computer/computer-pane'
import { RemoteDesktopViewer } from '@renderer/features/remote-desktop/remote-desktop-viewer'
import { applyLanguage } from '@renderer/lib/i18n'
import { resetRemoteDesktopSessionsForTest } from '@renderer/stores/remote-desktop-sessions'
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

function mountPane(control: 'agent' | 'you') {
  applyLanguage('en')
  seedStores()
  const computer = { control, remoteHost: { hostId: 'host', hostName: 'Remote' } }
  useThreadsStore.setState({
    replicas: { running: { state: { session: { computer } } } } as never,
  })
  let emit!: (message: RemoteDesktopViewerInbound) => void
  const send = vi.fn()
  resetRemoteDesktopSessionsForTest({
    openBinaryViewer: () => ({
      send,
      close() {},
      onMessage(listener) {
        emit = listener
        return () => {}
      },
    }),
    request: vi.fn().mockResolvedValue({ agentOperator: null }),
    supportsWebCodecs: () => false,
  })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 300, height: 150, close() {} }))
  const drawImage = vi.fn()
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA==')
  const view = render(
    <TooltipProvider>
      <ComputerPane panel="running" />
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
  const { view, canvas, live, send, emit } = mountPane('agent')
  act(() =>
    emit({
      type: 'control',
      message: {
        type: 'session.ready',
        mode: 'view',
        viewerId: 'v',
        activeController: null,
        codec: 'jpeg',
        hardware: false,
        width: 300,
        height: 150,
        displays: [],
        activeDisplayIndex: 0,
      },
    }),
  )
  await live()
  view.rerender(
    <TooltipProvider>
      <RemoteDesktopViewer hostId="host" name="Remote" routeKind="lan-direct" />
    </TooltipProvider>,
  )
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
