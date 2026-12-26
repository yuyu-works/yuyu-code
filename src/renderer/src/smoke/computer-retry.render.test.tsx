import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RemoteDesktopViewerInbound } from '@shared/remote-desktop'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ComputerPane from '@renderer/features/computer/computer-pane'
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

it('moves the Computer pointer and thumbnail to the new canvas after retry', async () => {
  applyLanguage('en')
  seedStores()
  const computer = { control: 'you', remoteHost: { hostId: 'host', hostName: 'Remote' } }
  useThreadsStore.setState({
    replicas: { running: { state: { session: { computer } } } } as never,
  })
  let emit!: (message: RemoteDesktopViewerInbound) => void
  resetRemoteDesktopSessionsForTest({
    openBinaryViewer: () => ({
      send() {},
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
