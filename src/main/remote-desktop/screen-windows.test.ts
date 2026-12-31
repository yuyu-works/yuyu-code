import { EventEmitter } from 'node:events'
import type { IpcMainEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import type { RemoteDesktopViewerInbound } from '@shared/remote-desktop'
import type { ScreenWindowApi } from '@shared/screen-window'
import { registerScreenWindowIpc, ScreenWindows } from './screen-windows'

const fake = vi.hoisted(() => ({
  expose: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  open: vi.fn(),
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: fake.expose },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }) },
}))
vi.mock('../events', () => ({ broadcast: vi.fn(), limitBroadcasts: vi.fn() }))
vi.mock('../window', () => ({ createScreenWindow: fake.create, currentWindow: () => null }))
vi.mock('../log', () => ({ createLogger: () => ({ error: vi.fn() }) }))
vi.mock('../renderer', () => ({ loadRenderer: async () => {} }))
vi.mock('../../preload/ipc', () => ({ send: fake.send, subscribe: () => vi.fn() }))
vi.mock('../../preload/rd-viewer', () => ({
  openRemoteDesktopBinaryViewer: fake.open,
  ownClipboard: {},
  systemKeys: undefined,
}))

await import('../../preload/screen')
const api = fake.expose.mock.calls[0]![1] as ScreenWindowApi

it.each([true, false])('shows a relay question before takeover (ready first: %s)', (ready) => {
  const windows = new ScreenWindows({ systemLocale: 'en' })
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    show: vi.fn(),
    focus: vi.fn(),
    close: vi.fn(),
  })
  fake.create.mockReturnValue(window)
  const handlers = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>()
  registerScreenWindowIpc(vi.fn(), (name, handler) => handlers.set(name, handler), windows)
  fake.send.mockImplementation((name: string, ...args: unknown[]) =>
    handlers.get(name)?.({ sender: contents } as unknown as IpcMainEvent, ...args),
  )
  const target = {
    hostId: 'other',
    hostName: 'Other',
    mode: 'control',
    quality: 'auto',
    routeKind: 'direct',
    deferShow: true,
  } as const
  windows.open(target)
  if (ready) window.emit('ready-to-show')
  expect(window.show).not.toHaveBeenCalled()
  let emit!: (message: RemoteDesktopViewerInbound) => void
  const answerConsent = vi.fn()
  fake.open.mockReturnValue({
    onMessage: (listener: typeof emit) => {
      emit = listener
      return () => {}
    },
    answerConsent,
  })
  const viewer = api.remoteDesktop.openBinaryViewer!(target.hostId)
  const receive = vi.fn()
  viewer.onMessage(receive)
  const question = { type: 'rd-consent', nodeName: 'Community' } as const
  emit(question)
  if (!ready) window.emit('ready-to-show')
  expect(window.show).toHaveBeenCalledTimes(1)
  expect(receive).toHaveBeenCalledWith(question)
  expect(answerConsent).not.toHaveBeenCalled()
  expect(windows.list()[0]?.taken).toBe(false)
  viewer.answerConsent!(true)
  expect(answerConsent).toHaveBeenCalledWith(true)
  expect(windows.list()[0]?.taken).toBe(false)
  api.screen.taken()
  expect(windows.list()[0]?.taken).toBe(true)
  api.screen.taken('user')
  expect(windows.list()[0]?.watchOnly).toBe('user')
  fake.send('screen-window:taken', 'unexpected')
  expect(windows.list()[0]?.watchOnly).toBe('user')
  api.screen.taken()
  expect(windows.list()[0]?.watchOnly).toBeUndefined()
  expect(window.show).toHaveBeenCalledTimes(1)
})

it.each(['cancel', 'failure'])('retires only the matching window on %s', (reason) => {
  const windows = new ScreenWindows({ systemLocale: 'en' })
  const handlers = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>()
  registerScreenWindowIpc(vi.fn(), (name, handler) => handlers.set(name, handler), windows)
  const send = (name: string, ...args: unknown[]) =>
    handlers.get(name)!({} as IpcMainEvent, ...args)
  const create = () =>
    Object.assign(new EventEmitter(), {
      webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
      isDestroyed: () => false,
      close: vi.fn(),
    })
  const first = create()
  const second = create()
  fake.create.mockReturnValueOnce(first).mockReturnValueOnce(second)
  const target = { hostId: 'a', hostName: 'A', mode: 'control', quality: 'auto', deferShow: true }
  send('screen-window:open', { ...target, requestId: 'first' })
  if (reason === 'cancel') send('screen-window:close', 'a', 'first')
  else {
    windows.reportFailed(first.webContents as unknown as IpcMainEvent['sender'], {
      code: 'failed',
      message: 'Could not connect',
    })
  }
  send('screen-window:open', { ...target, requestId: 'second' })
  first.emit('closed')
  send('screen-window:close', 'a', 'first')
  expect(first.close).toHaveBeenCalledTimes(1)
  expect(second.close).not.toHaveBeenCalled()
  expect(windows.list()).toMatchObject([{ hostId: 'a', requestId: 'second' }])
})
