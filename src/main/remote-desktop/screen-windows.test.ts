import { EventEmitter } from 'node:events'
import type { IpcMainEvent } from 'electron'
import type { AppState } from '../app-state'
import { expect, it, vi } from 'vitest'
import { SIGNED_OUT, type AccountStatus } from '@shared/account'
import type { RemoteDesktopViewerInbound } from '@shared/remote-desktop'
import type { ScreenWindowApi } from '@shared/screen-window'
import { registerScreenWindowIpc, ScreenWindows } from './screen-windows'

const fake = vi.hoisted(() => ({
  expose: vi.fn(),
  event: vi.fn(),
  command: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  invoke: vi.fn(),
  open: vi.fn(),
  main: vi.fn(() => [] as unknown[]),
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: fake.expose },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }) },
}))
vi.mock('../events', () => ({
  broadcast: vi.fn(),
  limitBroadcasts: vi.fn(),
  sendEvent: fake.event,
  sendCommand: fake.command,
}))
vi.mock('../window', () => ({
  createScreenWindow: fake.create,
  currentWindow: () => null,
  appWindows: fake.main,
}))
vi.mock('../log', () => ({ createLogger: () => ({ error: vi.fn() }) }))
vi.mock('../renderer', () => ({ loadRenderer: async () => {} }))
const incoming = new EventEmitter()
vi.mock('../../preload/ipc', () => ({
  send: fake.send,
  invoke: fake.invoke,
  subscribe: (channel: string) => (listener: () => void) => {
    incoming.on(channel, listener)
    return () => incoming.off(channel, listener)
  },
}))
vi.mock('../../preload/rd-viewer', () => ({
  openRemoteDesktopBinaryViewer: fake.open,
  ownClipboard: {},
  systemKeys: undefined,
}))

await import('../../preload/screen')
const api = fake.expose.mock.calls[0]![1] as ScreenWindowApi

it('notifies only the matching screen on return, once and without host data', () => {
  const windows = new ScreenWindows({ systemLocale: 'en' })
  const open = (id: string) => {
    const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
    const window = Object.assign(new EventEmitter(), {
      webContents: contents,
      isDestroyed: () => false,
    })
    fake.create.mockReturnValueOnce(window)
    windows.open({ hostId: id, hostName: id, mode: 'control', quality: 'auto', routeKind: 'p2p' })
    return { window, contents }
  }
  const a = open('a')
  const b = open('b')
  const online = { state: 'online', peer: true } as const
  const offline = { state: 'offline' } as const
  const report = (aOnline: boolean, bOnline: boolean) =>
    windows.hostsChanged([
      { id: 'a', removed: false, connection: aOnline ? online : offline },
      { id: 'b', removed: false, connection: bOnline ? online : { state: 'connecting' } },
    ])
  fake.event.mockClear()
  report(true, true)
  report(false, false)
  report(false, true)
  report(false, true)
  expect(fake.event.mock.calls).toEqual([[b.contents, 'screen-window:host-online', null]])
  report(true, true)
  expect(fake.event).toHaveBeenLastCalledWith(a.contents, 'screen-window:host-online', null)
  const wake = vi.fn()
  const off = api.screen.onHostOnline(wake)
  incoming.emit('screen-window:host-online', null)
  off()
  incoming.emit('screen-window:host-online', null)
  expect(wake).toHaveBeenCalledOnce()
  report(false, true)
  a.window.emit('closed')
  report(true, true)
  expect(fake.event).toHaveBeenCalledTimes(2)
})

it.each([
  ['an unread list', 1],
  ['a removed computer', 0],
  ['an empty list', 0],
  ['another account', 0],
  ['another account after an unread list', 0],
] as const)('remembers that a computer was away across %s: %d', (between, notices) => {
  let account = { id: 'owner' }
  const windows = new ScreenWindows({ systemLocale: 'en', account: { signedIn: () => account } })
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  fake.create.mockReturnValueOnce(
    Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false }),
  )
  windows.open({ hostId: 'a', hostName: 'A', mode: 'control', quality: 'auto', routeKind: 'p2p' })
  const report = (state: 'online' | 'offline', removed = false) =>
    windows.hostsChanged([
      { id: 'a', removed, connection: state === 'online' ? { state, peer: true } : { state } },
    ])
  fake.event.mockClear()
  report('online')
  report('offline')
  if (between === 'an unread list') {
    windows.hostsChanged(null)
    windows.hostsChanged(null)
  }
  if (between === 'a removed computer') report('offline', true)
  if (between === 'an empty list') windows.hostsChanged([])
  if (between.endsWith('after an unread list')) windows.hostsChanged(null)
  if (between.startsWith('another account')) account = { id: 'other' }
  expect(fake.event).not.toHaveBeenCalled()
  report('online')
  report('online')
  expect(fake.event).toHaveBeenCalledTimes(notices)
  if (notices) expect(fake.event).toHaveBeenCalledWith(contents, 'screen-window:host-online', null)
})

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
  api.screen.taken('user', 10)
  expect(windows.list()[0]?.watchOnly).toBe('user')
  fake.send('screen-window:taken', 'unexpected')
  fake.send('screen-window:taken', undefined, NaN)
  expect(windows.list()[0]?.watchOnly).toBe('user')
  expect(windows.list()[0]?.choiceAt).toBe(10)
  api.screen.taken(undefined, 20)
  expect(windows.list()[0]?.choiceAt).toBe(20)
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
  const mayEdit = vi.fn(() => true)
  const call = vi.fn().mockResolvedValue({
    remoteDesktop: { shortcuts: { mac: [{ id: 'save', hand: true }] }, enabled: true },
  })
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
    undefined,
    mayEdit,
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
  await expect(api.screen.shortcuts()).resolves.toEqual({ mac: [{ id: 'save', hand: true }] })
  expect(call).toHaveBeenCalledWith('studio', 'settings.get', undefined)
  await api.screen.shortcuts([{ id: 'save', hand: true }])
  expect(call).toHaveBeenLastCalledWith('studio', 'settings.update', {
    patch: { remoteDesktop: { shortcuts: { mac: [{ id: 'save', hand: true }] } } },
  })
  await expect(ipc({ event: { sender: {} } }, [])).rejects.toThrow()
  await expect(ipc({ event: { sender } }, { enabled: true, hostId: 'elsewhere' })).rejects.toThrow()
  mayEdit.mockReturnValue(false)
  await expect(api.screen.shortcuts([])).rejects.toThrow()
  expect(mayEdit).toHaveBeenCalledWith('studio')
  expect(call).toHaveBeenCalledTimes(2)
  call.mockResolvedValueOnce({ remoteDesktop: { enabled: true } })
  await expect(api.screen.shortcuts()).resolves.toBeUndefined()
})

it('shares explicit quality across trusted windows without waiting for sound release', async () => {
  const main = new EventEmitter()
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  const own = Object.assign(new EventEmitter(), {
    webContents: contents,
    close: vi.fn(),
    isDestroyed: () => false,
  })
  fake.main.mockReturnValue([{ webContents: main }])
  fake.create.mockReturnValueOnce(own)
  let owner: string | null = 'first'
  const state: Partial<AppState> = {}
  const windows = new ScreenWindows({
    systemLocale: 'en',
    account: { signedIn: () => (owner ? { id: owner } : null) },
    appState: { get: () => state, update: (patch) => Object.assign(state, patch) },
  })
  const invoke = vi.fn()
  registerScreenWindowIpc(invoke, vi.fn(), windows, { call: vi.fn() }, () => SIGNED_OUT)
  const call = invoke.mock.calls.find(([name]) => name === 'screen-window:quality')![2]
  const quality = (id: string, value: unknown = null, sender = main) =>
    call({ event: { sender } }, id, value)
  fake.invoke.mockImplementation((name, ...args) => {
    expect(name).toBe('screen-window:quality')
    return call({ event: { sender: contents } }, ...args)
  })
  const local = api.remoteDesktop.qualityPreference!
  expect(await quality('studio')).toBeNull()
  expect(await quality('studio', 'crisp')).toBe('crisp')
  expect(await quality('studio', 'ultra')).toBeNull()
  expect(await quality('studio', 'native', new EventEmitter())).toBeNull()
  expect(await quality('office')).toBeNull()
  windows.open({
    hostId: 'studio',
    hostName: 'Studio',
    mode: 'view',
    quality: 'crisp',
    routeKind: 'direct',
  })
  expect(await local('studio', null)).toBe('crisp')
  expect(await local('studio', 'auto')).toBeNull()
  windows.setTaken(contents as never)
  expect(await local('office', 'native')).toBeNull()
  expect(await local('studio', 'auto')).toBe('auto')
  expect(await quality('studio', 'smooth')).toBeNull()
  const current = windows.targetOf(contents as never)!
  expect(current.quality).toBe('auto')
  owner = 'second'
  expect(windows.targetOf(contents as never)).not.toHaveProperty('quality')
  windows.giveBack(contents as never, current)
  expect(fake.command.mock.lastCall?.[0].handover).not.toHaveProperty('quality')
  expect(await local('studio', 'native')).toBeNull()
  expect(await quality('studio')).toBeNull()
  own.emit('closed')
  expect(await local('studio', 'native')).toBeNull()
  expect(await quality('studio', 'smooth')).toBe('smooth')
  owner = 'first'
  expect(await quality('studio')).toBe('auto')
  owner = null
  expect(await quality('studio')).toBeNull()
  expect(await quality('studio', 'native')).toBeNull()
  fake.main.mockReturnValue([])
})

it('hands over the last local choice only after release, and waits for the actual close on return', async () => {
  const main = new EventEmitter()
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  const own = Object.assign(new EventEmitter(), {
    webContents: contents,
    close: vi.fn(),
    isDestroyed: () => false,
  })
  fake.main.mockReturnValue([{ webContents: main }])
  fake.create.mockReturnValueOnce(own)
  let desktopSound: Record<string, boolean> = {}
  const windows = new ScreenWindows({
    systemLocale: 'en',
    appState: {
      get: () => ({ desktopSound }),
      update: (patch) => {
        desktopSound = patch.desktopSound!
      },
    },
  })
  const handlers = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>()
  const invoke = vi.fn()
  registerScreenWindowIpc(
    invoke,
    (name, handler) => handlers.set(name, handler),
    windows,
    { call: vi.fn() },
    () => SIGNED_OUT,
  )
  const call = invoke.mock.calls.find(([name]) => name === 'screen-window:sound')![2]
  const sound = (id: string, value: boolean | null = null, mute = false) =>
    call({ event: { sender: main } }, id, value, mute) as Promise<boolean | null>
  const send = (sender: EventEmitter, name: string, ...args: unknown[]) =>
    handlers.get(name)!({ sender } as unknown as IpcMainEvent, ...args)
  fake.send.mockImplementation((name, ...args) => send(contents, name, ...args))
  fake.invoke.mockImplementation((name, ...args) => {
    expect(name).toBe('screen-window:sound')
    return call({ event: { sender: contents } }, ...args)
  })
  const local = api.remoteDesktop.soundPreference!
  const target = {
    hostId: 'studio',
    hostName: 'Studio',
    mode: 'view',
    quality: 'auto',
    routeKind: 'direct',
    requestId: 'one',
  } as const
  expect(await sound('studio')).toBe(false)
  expect(await sound('studio', true)).toBe(true)
  expect(await sound('office')).toBe(false)
  // Muting that computer is a choice of its own, under the same rules.
  expect(await sound('studio', null, true)).toBe(false)
  expect(await sound('studio', true, true)).toBe(true)
  expect(await sound('office', null, true)).toBe(false)
  expect(await sound('studio', false)).toBe(false)
  expect(await sound('studio', null, true)).toBe(true)
  expect(await sound('studio', true)).toBe(true)
  windows.open(target)
  const started = vi.fn()
  const take = local('studio', null).then(started)
  expect(await local('office', true)).toBeNull()
  expect(await local('studio', true)).toBeNull()
  expect(await sound('studio', false)).toBe(false)
  api.screen.taken()
  send(main, 'screen-window:sound-released', 'studio', 'old')
  await Promise.resolve()
  expect(started).not.toHaveBeenCalled()
  send(main, 'screen-window:sound-released', 'studio', 'one')
  await take
  expect(started).toHaveBeenCalledWith(false)
  expect(await sound('studio', true)).toBeNull()
  expect(await sound('studio', false, true)).toBeNull()
  expect(await local('studio', null, true)).toBe(true)
  expect(await local('studio', false, true)).toBe(false)
  expect(await local('studio', true)).toBe(true)
  const resumed = vi.fn()
  const back = sound('studio').then(resumed)
  windows.close('studio', 'one')
  await Promise.resolve()
  expect(resumed).not.toHaveBeenCalled()
  expect(await local('studio', false)).toBe(false)
  own.emit('closed')
  await back
  expect(resumed).toHaveBeenCalledWith(false)
  expect(await local('studio', true)).toBeNull()
  expect(await sound('studio')).toBe(false)
  fake.main.mockReturnValue([])
})
