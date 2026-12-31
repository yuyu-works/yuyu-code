import { EventEmitter } from 'node:events'
import type { IpcMainEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { SIGNED_OUT, type AccountStatus } from '@shared/account'
import type { RemoteDesktopViewerInbound } from '@shared/remote-desktop'
import type { ScreenWindowApi } from '@shared/screen-window'
import { registerScreenWindowIpc, ScreenWindows } from './screen-windows'

const fake = vi.hoisted(() => ({
  expose: vi.fn(),
  event: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  invoke: vi.fn(),
  open: vi.fn(),
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: fake.expose },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }) },
}))
vi.mock('../events', () => ({
  broadcast: vi.fn(),
  limitBroadcasts: vi.fn(),
  sendEvent: fake.event,
}))
vi.mock('../window', () => ({ createScreenWindow: fake.create, currentWindow: () => null }))
vi.mock('../log', () => ({ createLogger: () => ({ error: vi.fn() }) }))
vi.mock('../renderer', () => ({ loadRenderer: async () => {} }))
vi.mock('../../preload/ipc', () => ({
  invoke: fake.invoke,
  send: fake.send,
  subscribe: () => vi.fn(),
}))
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
  registerScreenWindowIpc(
    vi.fn(),
    (name, handler) => handlers.set(name, handler),
    windows,
    {
      call: vi.fn(),
    },
    () => SIGNED_OUT,
  )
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
  registerScreenWindowIpc(
    vi.fn(),
    (name, handler) => handlers.set(name, handler),
    windows,
    {
      call: vi.fn(),
    },
    () => SIGNED_OUT,
  )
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

it('delivers a hand-back only to the matching window and waits for that sender', async () => {
  const windows = new ScreenWindows({ systemLocale: 'en' })
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  fake.create.mockReturnValueOnce(
    Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false }),
  )
  windows.open({
    hostId: 'a',
    hostName: 'A',
    requestId: 'new',
    mode: 'control',
    quality: 'auto',
    routeKind: 'direct',
  })
  const sender = contents as unknown as IpcMainEvent['sender']
  windows.setTaken(sender)
  const handle = vi.fn()
  const handlers = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>()
  registerScreenWindowIpc(
    handle,
    (name, handler) => handlers.set(name, handler),
    windows,
    {
      call: vi.fn(),
    },
    () => SIGNED_OUT,
  )
  const forward = handle.mock.calls.find(([channel]) => channel === 'screen-window:hand-back')?.[2]
  expect(forward).toBeDefined()
  fake.event.mockClear()
  await forward({}, 'a', 'old', 'intent', false)
  expect(fake.event).not.toHaveBeenCalled()
  const done = vi.fn()
  const wait = forward({}, 'a', 'new', 'intent', false).then(done)
  expect(fake.event).toHaveBeenCalledWith(sender, 'screen-window:mark-hand-back', {
    id: 'intent',
    cancel: false,
  })
  const ack = handlers.get('screen-window:hand-back-marked')!
  ack({ sender: {} } as IpcMainEvent, 'intent')
  ack({ sender } as IpcMainEvent, 'another')
  await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  ack({ sender } as IpcMainEvent, 'intent')
  await wait
  expect(done).toHaveBeenCalledOnce()
  await forward({}, 'a', 'new', 'intent', true)
  expect(fake.event).toHaveBeenLastCalledWith(sender, 'screen-window:mark-hand-back', {
    id: 'intent',
    cancel: true,
  })
})

it('only reads and edits shortcuts for the computer bound to the calling screen', async () => {
  const windows = new ScreenWindows({ systemLocale: 'en' })
  const sender = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  fake.create.mockReturnValueOnce(
    Object.assign(new EventEmitter(), { webContents: sender, isDestroyed: () => false }),
  )
  windows.open({
    hostId: 'studio',
    hostName: 'Studio',
    platform: 'darwin',
    mode: 'control',
    quality: 'auto',
    routeKind: 'direct',
  })
  const handle = vi.fn()
  const call = vi
    .fn()
    .mockResolvedValue({ remoteDesktop: { shortcuts: { mac: [{ id: 'save' }] }, enabled: true } })
  registerScreenWindowIpc(
    handle,
    vi.fn(),
    windows,
    { call },
    () =>
      ({
        state: 'signed-in',
        account: { id: 'account-a' },
      }) as AccountStatus,
  )
  const ipc = handle.mock.calls.find(([name]) => name === 'screen-window:shortcuts')?.[2]
  expect(ipc).toBeDefined()
  const identity = handle.mock.calls.find(
    ([name]) => name === 'screen-window:shortcut-account',
  )?.[2]
  fake.invoke.mockImplementation(async (name, items) => {
    if (name === 'screen-window:shortcut-account') return identity({ event: { sender } })
    expect(name).toBe('screen-window:shortcuts')
    return ipc({ event: { sender } }, items)
  })
  await expect(api.screen.shortcutAccount()).resolves.toBe('account-a')
  expect(() => identity({ event: { sender: {} } })).toThrow()
  await expect(api.screen.shortcuts()).resolves.toEqual({ mac: [{ id: 'save' }] })
  expect(call).toHaveBeenCalledWith('studio', 'settings.get', undefined)
  await api.screen.shortcuts([{ id: 'save' }])
  expect(call).toHaveBeenLastCalledWith('studio', 'settings.update', {
    patch: { remoteDesktop: { shortcuts: { mac: [{ id: 'save' }] } } },
  })
  await expect(ipc({ event: { sender: {} } }, [])).rejects.toThrow()
  await expect(ipc({ event: { sender } }, { enabled: true, hostId: 'elsewhere' })).rejects.toThrow()
  expect(call).toHaveBeenCalledTimes(2)
  call.mockResolvedValueOnce({ remoteDesktop: { enabled: true } })
  await expect(api.screen.shortcuts()).resolves.toBeUndefined()
})
