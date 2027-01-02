import { EventEmitter } from 'node:events'
import type { IpcMainEvent } from 'electron'
import type { AppState } from '../app-state'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SIGNED_OUT, type AccountStatus } from '@shared/account'
import type { RemoteDesktopViewerInbound } from '@shared/remote-desktop'
import type { ScreenWindowApi } from '@shared/screen-window'
import { registerScreenWindowIpc, ScreenWindows } from './screen-windows'

const fake = await vi.hoisted(async () => ({
  activate: vi.fn(),
  expose: vi.fn(),
  event: vi.fn(),
  command: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  show: vi.fn(),
  screen: Object.assign(new (await import('node:events')).EventEmitter(), {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }),
    getDisplayMatching: vi.fn(),
    getAllDisplays: vi.fn(),
  }),
  saved: vi.fn(),
  invoke: vi.fn(),
  open: vi.fn(),
  main: vi.fn(() => [] as unknown[]),
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: fake.expose },
  screen: fake.screen,
  app: { getPath: () => '/fake', focus: fake.activate },
}))
vi.mock('../json-file', () => ({
  readJsonFile: async () => ({ kind: 'missing' }),
  JsonFileWriter: class {
    schedule = fake.saved
  },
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
  showMainWindow: fake.show,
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
  const close = vi.fn()
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  fake.create.mockReturnValueOnce(
    Object.assign(new EventEmitter(), { webContents: contents, close, isDestroyed: () => false }),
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
  expect(close).toHaveBeenCalledTimes(notices ? 0 : 1)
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

it('keeps a small window on screen and restores the original standalone window', async ({
  onTestFinished,
}) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', platform)
  })
  const displays = [
    fake.screen.getPrimaryDisplay(),
    { workArea: { x: 1200, y: 24, width: 1600, height: 900 } },
  ]
  fake.screen.getDisplayMatching.mockImplementation(() => displays.at(-1))
  fake.screen.getAllDisplays.mockImplementation(() => displays)
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  const owner = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    getBounds: () => ({ x: 1250, y: 30, width: 800, height: 600 }),
    close: vi.fn(),
    show: vi.fn(),
    hide: vi.fn(),
    focus: vi.fn(),
  })
  fake.create.mockReturnValueOnce(owner)
  const windows = new ScreenWindows({ systemLocale: 'en' })
  windows.open({
    hostId: 'host',
    hostName: 'Studio',
    requestId: 'source',
    mode: 'control',
    quality: 'auto',
    routeKind: 'direct',
  })
  const sender = contents as unknown as IpcMainEvent['sender']
  windows.setTaken(sender)
  const handle = vi.fn()
  registerScreenWindowIpc(handle, vi.fn(), windows, { call: vi.fn() }, () => SIGNED_OUT)
  const prepare = handle.mock.calls.find(([name]) => name === 'screen-window:small')?.[2]
  expect(prepare).toBeDefined()
  const caller = { event: { sender }, window: owner }
  expect(await prepare(caller, NaN)).toBeNull()
  const open = contents.setWindowOpenHandler.mock.calls[0]![0]
  const frameName = await prepare(caller, 2)
  expect(open({ url: 'https://example.org/', frameName }).action).toBe('deny')
  const respond = open({ url: 'about:blank', frameName })
  expect(respond.action).toBe('allow')
  expect(open({ url: 'about:blank', frameName }).action).toBe('deny')
  let rect = { x: 2400, y: 714, width: 380, height: 190 }
  const child = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
    isDestroyed: () => false,
    destroy: vi.fn(),
    close: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    setAspectRatio: vi.fn(),
    setMinimumSize: vi.fn(),
    showInactive: vi.fn(),
    setMaximumSize: vi.fn(),
    getBounds: () => rect,
    setBounds: (value: typeof rect) => {
      rect = value
    },
  })
  fake.create.mockReturnValueOnce(child)
  respond.createWindow({})
  expect(fake.create.mock.calls.at(-1)?.[0]).toMatchObject({
    ...rect,
    type: 'panel',
    acceptFirstMouse: true,
    frame: false,
    minWidth: 240,
    maxWidth: 800,
    maxHeight: 400,
    focusable: false,
    skipTaskbar: true,
    roundedCorners: true,
  })
  expect(child.showInactive).toHaveBeenCalledOnce()
  expect(child.setAspectRatio).toHaveBeenCalledWith(2)
  expect(child.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating')
  expect(child.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(
    true,
    expect.objectContaining({ visibleOnFullScreen: true }),
  )
  contents.emit('did-start-loading')
  contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  expect(child.destroy).not.toHaveBeenCalled()
  expect(owner.hide).toHaveBeenCalledOnce()
  expect(windows.list()[0]?.small).toBe(true)
  rect = { x: 1240, y: 100, width: 560, height: 280 }
  child.emit('resize')
  expect(fake.saved).toHaveBeenCalledWith(rect)
  displays.pop()
  fake.screen.emit('display-removed')
  expect(rect.x + rect.width).toBeLessThanOrEqual(1200)
  expect(rect).toEqual({ x: 620, y: 500, width: 560, height: 280 })
  owner.focus.mockClear()
  child.emit('closed')
  expect(fake.activate).toHaveBeenCalledWith({ steal: true })
  expect(owner.focus).toHaveBeenCalledOnce()
  expect(owner.show).toHaveBeenCalledOnce()
  expect(windows.list()[0]?.small).toBeFalsy()
  expect(fake.screen.listenerCount('display-removed')).toBe(0)
  const next = await prepare(caller, 2)
  fake.create.mockReturnValueOnce(child)
  open({ url: 'about:blank', frameName: next }).createWindow({})
  expect(fake.create.mock.calls.at(-1)?.[0]).toMatchObject(rect)
  const short = { workArea: { x: 0, y: 0, width: 800, height: 450 } }
  const primary = vi.spyOn(fake.screen, 'getPrimaryDisplay').mockReturnValue(short)
  fake.screen.getAllDisplays.mockReturnValue([short])
  fake.screen.emit('display-metrics-changed')
  expect(rect.x + rect.width).toBeLessThanOrEqual(800)
  expect(rect.y + rect.height).toBeLessThanOrEqual(450)
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(child.close).toHaveBeenCalledOnce()
  child.emit('closed')

  // With a tall picture the usual minimum width would hide the bottom controls.
  const ratio = 9 / 16
  const tall = { workArea: { x: 800, y: 0, width: 1440, height: 1200 } }
  const available = [short]
  fake.screen.getDisplayMatching.mockImplementation(() => available.at(-1))
  fake.screen.getAllDisplays.mockImplementation(() => available)
  const portrait = await prepare(caller, ratio)
  fake.create.mockReturnValueOnce(child)
  open({ url: 'about:blank', frameName: portrait }).createWindow({})
  const options = fake.create.mock.calls.at(-1)![0]
  rect = { x: options.x, y: options.y, width: options.width, height: options.height }
  const fits = (area: typeof short.workArea) => {
    expect(rect.x).toBeGreaterThanOrEqual(area.x)
    expect(rect.y).toBeGreaterThanOrEqual(area.y)
    expect(rect.x + rect.width).toBeLessThanOrEqual(area.x + area.width)
    expect(rect.y + rect.height).toBeLessThanOrEqual(area.y + area.height)
    expect(rect.height).toBe(Math.round(rect.width / ratio))
  }
  fits(short.workArea)
  expect(options).toMatchObject({ minWidth: 126, minHeight: 224 })
  available.push(tall)
  rect = { x: 900, y: 50, width: 420, height: 747 }
  fake.screen.emit('display-metrics-changed')
  fits(tall.workArea)
  expect(child.setMinimumSize).toHaveBeenLastCalledWith(240, 427)
  available.pop()
  fake.screen.emit('display-removed')
  fits(short.workArea)
  expect(child.setMinimumSize).toHaveBeenLastCalledWith(126, 224)
  short.workArea.height = 320
  fake.screen.emit('display-metrics-changed')
  fits(short.workArea)
  expect(child.setMinimumSize).toHaveBeenLastCalledWith(90, 160)
  short.workArea.height = 900
  fake.screen.emit('display-metrics-changed')
  fits(short.workArea)
  expect(rect.width).toBe(240)
  expect(child.setMinimumSize).toHaveBeenLastCalledWith(240, 427)
  owner.show.mockClear()
  child.destroy.mockClear().mockImplementation(() => child.emit('closed'))
  windows.closeAll()
  expect(child.destroy).toHaveBeenCalledOnce()
  expect(owner.close).toHaveBeenCalledOnce()
  expect(owner.show).not.toHaveBeenCalled()
  primary.mockRestore()
})

it('opens a second display without moving the first and closes only the requested window', () => {
  fake.create.mockClear()
  const make = () => {
    const win = Object.assign(new EventEmitter(), {
      webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
      isDestroyed: () => false,
      isMinimized: () => false,
      focus: vi.fn(),
      show: vi.fn(),
      close: vi.fn(() => {
        win.emit('closed')
      }),
    })
    fake.create.mockReturnValueOnce(win)
    return win
  }
  const windows = new ScreenWindows({ systemLocale: 'en' })
  const handlers = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>()
  registerScreenWindowIpc(
    vi.fn(),
    (name, handler) => handlers.set(name, handler),
    windows,
    { call: vi.fn() },
    () => SIGNED_OUT,
  )
  const original = make()
  const target = {
    hostId: 'a',
    hostName: 'Studio',
    mode: 'control',
    quality: 'native',
    routeKind: 'p2p',
    requestId: 'primary',
  } as const
  windows.open(target)
  const sender = original.webContents as unknown as IpcMainEvent['sender']
  windows.setTaken(sender)
  const open = (hostId: string) =>
    handlers.get('screen-window:display')?.({ sender } as IpcMainEvent, {
      type: 'open',
      target: { ...target, hostId, displayIndex: 1, watchOnly: 'user' },
    })
  const extra = make()
  open('different')
  expect(fake.create).toHaveBeenCalledTimes(1)
  open('a')
  expect(fake.create).toHaveBeenCalledTimes(2)
  const peer = extra.webContents as unknown as IpcMainEvent['sender']
  expect(windows.targetOf(peer)).toMatchObject({
    hostId: 'a',
    displayIndex: 1,
    mode: 'view',
    additional: true,
  })
  expect(windows.targetOf(peer)?.requestId).not.toBe('primary')
  expect(windows.targetOf(peer)?.watchOnly).toBeUndefined()
  windows.setTaken(peer)
  const join = (sender: IpcMainEvent['sender'], viewerId: string, index: number | null) =>
    handlers.get('screen-window:display')?.({ sender } as IpcMainEvent, {
      type: 'state',
      hostId: 'a',
      viewerId,
      index,
    })
  join(sender, 'first', 0)
  join(peer, 'second', 1)
  join(sender, 'new', 0)
  const peers = (ids: string[]) =>
    expect(fake.event).toHaveBeenCalledWith(peer, 'screen-window:displays', {
      hostId: 'a',
      viewerId: 'second',
      peers: ids,
    })
  peers(['first'])
  peers(['new'])
  open('a')
  expect(fake.create).toHaveBeenCalledTimes(2)
  expect(extra.focus).toHaveBeenCalledOnce()
  expect(windows.list().filter((w) => w.taken)).toHaveLength(2)
  fake.event.mockClear()
  windows.setTaken(peer, 'user', 3)
  expect(fake.event).not.toHaveBeenCalled()
  handlers.get('screen-window:display')?.({ sender: peer } as IpcMainEvent, {
    type: 'owner',
    hostId: 'other',
    choiceAt: 4,
  })
  expect(fake.event).not.toHaveBeenCalled()
  handlers.get('screen-window:display')?.({ sender: peer } as IpcMainEvent, {
    type: 'owner',
    hostId: 'a',
    choiceAt: 5,
  })
  expect(fake.event).toHaveBeenCalledExactlyOnceWith(sender, 'screen-window:owner', 5)
  expect(windows.targetOf(peer)).toMatchObject({ watchOnly: 'owner', choiceAt: 5 })
  fake.event.mockClear()
  windows.closeOf(sender)
  handlers.get('screen-window:display')?.({ sender: peer } as IpcMainEvent, {
    type: 'relieved',
    hostId: 'a',
    viewerId: 'second',
    from: 'new',
    done: true,
  })
  peers([])
  expect(extra.close).not.toHaveBeenCalled()
  expect(windows.list()).toHaveLength(1)
  expect(windows.targetOf(peer)?.displayIndex).toBe(1)
  const main = new EventEmitter() as unknown as IpcMainEvent['sender']
  const openFirst = () =>
    handlers.get('screen-window:display')?.({ sender: peer } as IpcMainEvent, {
      type: 'open',
      target: { ...target, displayIndex: 0 },
    })
  join(main, 'page', 0)
  fake.show.mockClear()
  fake.event.mockClear()
  openFirst()
  expect(fake.show).not.toHaveBeenCalled()
  expect(fake.event).toHaveBeenCalledExactlyOnceWith(main, 'app:command', {
    kind: 'open-remote-desktop',
    hostId: 'a',
  })
  expect(fake.create).toHaveBeenCalledTimes(2)
  fake.event.mockClear()
  join(main, 'page', null)
  const reopened = make()
  openFirst()
  expect(fake.show).not.toHaveBeenCalled()
  expect(fake.event).not.toHaveBeenCalledWith(main, 'app:command', expect.anything())
  expect(fake.create).toHaveBeenCalledTimes(3)
  peers(['page'])
  expect(
    windows.targetOf(reopened.webContents as unknown as IpcMainEvent['sender'])?.displayIndex,
  ).toBe(0)
  openFirst()
  expect(reopened.focus).toHaveBeenCalledOnce()
  windows.closeAll()
  expect(reopened.close).toHaveBeenCalledOnce()
  expect(extra.close).toHaveBeenCalledOnce()
  expect(windows.list()).toHaveLength(0)
})

it.each([
  'taken over',
  'refused',
  'no answer',
  'closed twice',
  'quitting',
  'on its own',
  'by its page',
])('lets another window take the control over before one closes: %s', (how) => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const windows = new ScreenWindows({ systemLocale: 'en' })
  windows.quitting = () => how === 'quitting'
  const closed: number[] = []
  const make = (index: number) => {
    const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
    const win = Object.assign(new EventEmitter(), {
      webContents: contents,
      isDestroyed: () => false,
      close: () => {
        const event = { preventDefault: vi.fn() }
        win.emit('close', event)
        if (event.preventDefault.mock.calls.length) return
        closed.push(index)
        win.emit('closed')
      },
    })
    fake.create.mockReturnValueOnce(win)
    windows.open({
      hostId: 'a',
      hostName: 'A',
      mode: 'control',
      routeKind: 'p2p',
      requestId: 'r' + index,
      displayIndex: index,
      additional: index > 0,
    })
    const sender = contents as unknown as IpcMainEvent['sender']
    windows.setTaken(sender)
    return { win, sender }
  }
  const alone = how === 'on its own'
  const [first, second, third] = (alone ? [0] : [0, 1, 2]).map(make)
  const join = (sender: IpcMainEvent['sender'], index: number) =>
    windows.display(sender, { type: 'state', hostId: 'a', viewerId: 'v' + index, index })
  for (const [index, one] of [first, second, third].entries()) if (one) join(one.sender, index)
  const told = (sender: IpcMainEvent['sender']) =>
    fake.event.mock.calls.filter((call) => call[0] === sender && call[2]?.closing === 'v0').length
  const answer = (sender: IpcMainEvent['sender'], index: number, done: boolean) =>
    windows.display(sender, {
      type: 'relieved',
      hostId: 'a',
      viewerId: 'v' + index,
      from: 'v0',
      done,
    })
  fake.event.mockClear()
  if (how === 'by its page') windows.closeOf(first!.sender)
  else first!.win.close()
  if (alone || how === 'quitting') return expect(closed).toEqual([0])
  // The closing window hears it too, and lets go of the control without asking for it again.
  expect([told(first!.sender), told(second!.sender), told(third!.sender)]).toEqual([1, 1, 0])
  expect(closed).toEqual([])
  answer(third!.sender, 1, true)
  expect(closed).toEqual([])
  if (how === 'closed twice') first!.win.close()
  else if (how === 'no answer') {
    vi.advanceTimersByTime(999)
    expect(closed).toEqual([])
    vi.advanceTimersByTime(1)
  } else if (how === 'refused') {
    answer(second!.sender, 1, false)
    expect([told(third!.sender), closed.length]).toEqual([1, 0])
    answer(third!.sender, 2, false)
  } else answer(second!.sender, 1, true)
  expect(closed).toEqual([0])
  vi.runAllTimers()
  expect(closed).toEqual([0])
})

it('tells only the windows of a computer that its settings changed, and nothing of them', () => {
  const windows = new ScreenWindows({ systemLocale: 'en' })
  const open = (hostId: string) => {
    const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
    fake.create.mockReturnValueOnce(
      Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false }),
    )
    windows.open({ hostId, hostName: hostId, mode: 'control', routeKind: 'p2p' })
    return contents
  }
  const a = open('a')
  open('b')
  fake.event.mockClear()
  windows.hostEvent('a', { type: 'projects.changed' })
  windows.hostEvent('a', null)
  expect(fake.event).not.toHaveBeenCalled()
  windows.hostEvent('a', { type: 'settings.changed', settings: { secret: 1 } })
  expect(fake.event.mock.calls).toEqual([[a, 'screen-window:shortcuts-changed', null]])
  const reload = vi.fn()
  const off = api.screen.onShortcutsChanged(reload)
  incoming.emit('screen-window:shortcuts-changed', null)
  off()
  incoming.emit('screen-window:shortcuts-changed', null)
  expect(reload).toHaveBeenCalledOnce()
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
  await expect(ipc({ event: { sender } }, [null, { id: 'unknown' }])).rejects.toThrow()
  expect(call).toHaveBeenCalledTimes(2)
  await ipc({ event: { sender } }, [])
  expect(call).toHaveBeenLastCalledWith('studio', 'settings.update', {
    patch: { remoteDesktop: { shortcuts: { mac: [] } } },
  })
  mayEdit.mockReturnValue(false)
  await expect(api.screen.shortcuts([])).rejects.toThrow()
  expect(mayEdit).toHaveBeenCalledWith('studio')
  expect(call).toHaveBeenCalledTimes(3)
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

it.each([
  'cloud off',
  'return first then second',
  'return second then first',
  'main ended',
  'main reload',
  'main reconnect',
  'main only',
  'main lost display',
  'main lost display with spare',
  'extra lost display',
  'extra lost display with spare',
  'disconnect',
  'unplug',
  'unplug with spare',
  'quit',
  'account',
  'removed',
  'close',
  'return',
])('keeps displays separate through %s', async (action) => {
  let account = 'a'
  let cloud = true
  const windows = new ScreenWindows({
    cloudOn: () => cloud,
    systemLocale: 'en',
    account: { signedIn: () => ({ id: account }) },
    appState: { get: () => ({ desktopSound: { studio: true } }), update: vi.fn() },
  })
  const handlers = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>()
  const handle = vi.fn()
  registerScreenWindowIpc(
    handle,
    (name, handler) => handlers.set(name, handler),
    windows,
    { call: vi.fn() },
    () => SIGNED_OUT,
  )
  const make = () => {
    const win = Object.assign(new EventEmitter(), {
      webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
      isDestroyed: () => false,
      isMinimized: () => false,
      focus: vi.fn(),
      show: vi.fn(),
      close: vi.fn(() => {
        win.emit('closed')
      }),
    })
    fake.create.mockReturnValueOnce(win)
    const sender = win.webContents as unknown as IpcMainEvent['sender']
    return {
      win,
      sender,
      send: (value: unknown) =>
        handlers.get('screen-window:display')!({ sender } as IpcMainEvent, value),
    }
  }
  const first = make()
  const target = {
    hostId: 'studio',
    hostName: 'Studio',
    mode: 'control',
    requestId: 'one',
    routeKind: 'direct',
    displayIndex: 0,
  } as const
  windows.open(target)
  windows.setTaken(first.sender, 'user', 1)
  const next = make()
  const open = { type: 'open', target: { ...target, displayIndex: 1 } }
  first.send(open)
  first.send(open)
  expect(next.win.focus).toHaveBeenCalledOnce()
  expect(windows.targetOf(next.sender)).toMatchObject({
    mode: 'view',
    watchOnly: 'user',
    displayIndex: 1,
  })
  windows.setTaken(next.sender, 'user', 1)
  const state = {
    type: 'state',
    hostId: 'studio',
    index: 0,
    viewerId: 'first',
    displays: [
      { id: 77, index: 0 },
      { id: 78, index: 1 },
    ],
  }
  first.send(state)
  next.send({ ...state, index: 1, viewerId: 'second' })
  const select = handle.mock.calls.find(([channel]) => channel === 'screen-window:select')![2]
  expect(await select({ event: { sender: first.sender } }, 'studio', 1)).toBe(false)
  expect(next.win.focus).toHaveBeenCalledTimes(2)
  expect(await select({ event: { sender: first.sender } }, 'another', 1)).toBe(false)
  expect(await windows.sound(first.sender, 'studio', null)).toBe(true)
  expect(await windows.sound(next.sender, 'studio', true)).toBeNull()
  const played = vi.fn()
  expect(windows.quality(first.sender, 'studio', null)).toBeNull()
  expect(windows.quality(next.sender, 'studio', null)).toBeNull()
  expect(windows.quality(next.sender, 'studio', 'native')).toBe('native')
  expect(windows.quality(first.sender, 'studio', 'smooth')).toBe('smooth')
  expect(windows.targetOf(next.sender)?.quality).toBe('native')
  const pending = windows.sound(next.sender, 'studio', null).then(played)
  first.send({ type: 'leave', hostId: 'studio', viewerId: 'first' })
  first.send({ ...state, viewerId: 'retry' })
  first.send({ ...state, viewerId: 'retry', index: null })
  first.send({ ...state, viewerId: 'retry' })
  next.send({
    ...state,
    index: 1,
    viewerId: 'second',
    displays: [
      { id: 77, index: 0 },
      { id: 78, index: 1, width: 800 },
    ],
  })
  await Promise.resolve()
  expect(played).not.toHaveBeenCalled()
  expect(windows.list()).toHaveLength(2)
  if (action.startsWith('main ') || action.startsWith('extra ') || action.startsWith('return ')) {
    const reverse = action === 'return second then first'
    const back = reverse ? next : first
    const remaining = reverse ? first : next
    const index = reverse ? 1 : 0
    const requestId = windows.targetOf(back.sender)!.requestId
    fake.command.mockClear()
    windows.giveBack(back.sender, { ...target, displayIndex: index })
    expect(fake.command).toHaveBeenCalledExactlyOnceWith({
      kind: 'show-screen',
      handover: expect.objectContaining({ requestId, displayIndex: index }),
    })
    expect(back.win.close).not.toHaveBeenCalled()
    const main = new EventEmitter()
    const send = (value: unknown) => windows.display(main as never, value)
    const live = { ...state, viewerId: 'main', index }
    send(live)
    windows.close('studio', requestId)
    expect(back.win.close).toHaveBeenCalledOnce()
    expect(windows.list()).toMatchObject([{ additional: true, taken: true }])
    if (action.startsWith('return ')) {
      fake.command.mockClear()
      windows.giveBack(remaining.sender, { ...target, displayIndex: 1 - index })
      expect(fake.command).toHaveBeenCalledExactlyOnceWith({
        kind: 'show-screen',
        handover: expect.objectContaining({
          requestId: windows.targetOf(remaining.sender)!.requestId,
          displayIndex: 1 - index,
        }),
      })
      expect(remaining.win.close).not.toHaveBeenCalled()
      windows.close('studio', windows.targetOf(remaining.sender)!.requestId)
      expect(windows.list()).toEqual([])
    } else if (action === 'main only') {
      fake.show.mockClear()
      fake.event.mockClear()
      expect(windows.select(remaining.sender, 'studio', 0)).toBe(false)
      expect(fake.show).not.toHaveBeenCalled()
      expect(fake.event).toHaveBeenCalledExactlyOnceWith(main, 'app:command', {
        kind: 'open-remote-desktop',
        hostId: 'studio',
      })
      fake.event.mockClear()
      remaining.send({ type: 'open', target: { ...target, displayIndex: 0 } })
      expect(fake.show).not.toHaveBeenCalled()
      expect(fake.event).toHaveBeenCalledExactlyOnceWith(main, 'app:command', {
        kind: 'open-remote-desktop',
        hostId: 'studio',
      })
      expect(windows.list()).toHaveLength(1)
      fake.event.mockClear()
      send({ type: 'open', target: { ...target, displayIndex: 0 } })
      expect(fake.event).not.toHaveBeenCalled()
      windows.closeOf(remaining.sender)
      send({
        type: 'relieved',
        hostId: 'studio',
        viewerId: 'main',
        from: 'second',
        done: true,
      })
      send({ ...live, displays: [{ id: 78, index: 0 }] })
      expect(windows.list()).toEqual([])
      fake.show.mockClear()
      fake.event.mockClear()
      expect(windows.select(first.sender, 'studio', 0)).toBe(false)
      expect(fake.show).not.toHaveBeenCalled()
      expect(fake.event).toHaveBeenCalledExactlyOnceWith(main, 'app:command', {
        kind: 'open-remote-desktop',
        hostId: 'studio',
      })
    } else if (action.includes('lost display')) {
      const lostMain = action.startsWith('main')
      const displays = [{ id: lostMain ? 78 : 77, index: 0 }]
      if (action.endsWith('spare')) displays.push({ id: 79, index: 1 })
      const update = { ...live, displays }
      if (action.endsWith('spare')) send(update)
      else remaining.send({ ...update, viewerId: 'second' })
      expect(remaining.win.close).toHaveBeenCalledTimes(lostMain ? 0 : 1)
      if (lostMain) {
        expect(windows.list()[0]?.additional).toBeFalsy()
        expect(windows.targetOf(remaining.sender)?.displayIndex).toBe(0)
      }
    } else {
      send({ type: 'leave', hostId: 'studio', viewerId: 'main' })
      expect(windows.list()[0]?.additional).toBe(true)
      if (action === 'main reload')
        main.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      else if (action === 'main ended') send({ type: 'ended', hostId: 'studio' })
      else {
        remaining.send({ ...state, viewerId: 'second', displays: [{ id: 78, index: 0 }] })
        expect(windows.list()[0]?.additional).toBe(true)
        send({ ...live, viewerId: 'new-line' })
        send({ ...live, viewerId: 'new-line', index: null })
        expect(windows.list()[0]?.additional).toBe(true)
        send({ ...live, viewerId: 'new-line' })
      }
      expect(!!windows.list()[0]?.additional).toBe(action === 'main reconnect')
    }
    windows.closeAll()
    await pending
    return
  }
  if (action === 'return') {
    windows.giveBack(next.sender, { ...target, displayIndex: 1, mode: 'view' })
    expect(fake.command).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'show-screen',
        handover: expect.objectContaining({
          displayIndex: 1,
          requestId: windows.targetOf(next.sender)?.requestId,
        }),
      }),
    )
    windows.close('studio', windows.targetOf(next.sender)?.requestId)
    expect(first.win.close).not.toHaveBeenCalled()
    expect(next.win.close).toHaveBeenCalledOnce()
    windows.closeAll()
  }
  if (action === 'close' || action.startsWith('unplug')) {
    if (action === 'close') {
      windows.closeOf(first.sender)
      next.send({
        type: 'relieved',
        hostId: 'studio',
        viewerId: 'second',
        from: 'retry',
        done: true,
      })
    } else {
      const displays = [{ id: 78, index: 0 }]
      if (action === 'unplug with spare') displays.push({ id: 79, index: 1 })
      next.send({ ...state, viewerId: 'second', displays })
      expect(first.win.close).toHaveBeenCalledOnce()
    }
    await pending
    expect(first.win.close).toHaveBeenCalledOnce()
    expect(next.win.close).not.toHaveBeenCalled()
    expect(played).toHaveBeenCalledWith(true)
    windows.focus('studio')
    expect(next.win.focus).toHaveBeenCalledTimes(3)
    expect(windows.targetOf(next.sender)?.displayIndex).toBe(action === 'close' ? 1 : 0)
    windows.closeAll()
  }
  if (action === 'cloud off') {
    cloud = false
    windows.hostsChanged(null)
  }
  if (action === 'quit') windows.closeAll()
  if (action === 'disconnect') {
    next.send({ type: 'disconnect', hostId: 'another' })
    expect(windows.list()).toHaveLength(2)
    next.send({ type: 'disconnect', hostId: 'studio' })
  }
  if (action === 'account' || action === 'removed') {
    windows.hostsChanged(null)
    expect(windows.list()).toHaveLength(2)
    if (action === 'account') account = 'b'
    windows.hostsChanged(action === 'account' ? null : [])
  }
  expect(windows.list()).toEqual([])
  expect(first.win.close).toHaveBeenCalledOnce()
  expect(next.win.close).toHaveBeenCalledOnce()
  await pending
})

it('closes a direct small viewer normally on sign out without a host update', async () => {
  const { prepareSmallWindow, openSmallWindow } = await import('./small-window')
  let account: { id: string } | null = { id: 'a' }
  const windows = new ScreenWindows({ systemLocale: 'en', account: { signedIn: () => account } })
  const source = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  const owner = Object.assign(new EventEmitter(), {
    webContents: source,
    isDestroyed: () => false,
    getBounds: () => ({}),
  })
  const child = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
    isDestroyed: () => false,
    setAspectRatio: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    showInactive: vi.fn(),
    getBounds: () => ({}),
    close: vi.fn(),
    destroy: vi.fn(),
  })
  fake.screen.getDisplayMatching.mockReturnValue(fake.screen.getPrimaryDisplay())
  fake.screen.getAllDisplays.mockReturnValue([fake.screen.getPrimaryDisplay()])
  const frameName = await prepareSmallWindow(source as never, 2)
  const result = openSmallWindow(
    owner as never,
    { url: 'about:blank', frameName: frameName! },
    () => child as never,
  )
  if (result?.action !== 'allow') throw new Error('Small window unavailable')
  result.createWindow!({})
  try {
    windows.hostsChanged(null)
    expect(child.close).not.toHaveBeenCalled()
    account = null
    windows.hostsChanged(null)
    expect(child.close).toHaveBeenCalledOnce()
    expect(child.destroy).not.toHaveBeenCalled()
  } finally {
    child.emit('closed')
  }
})

it.each(['first-then-second', 'second-then-first', 'unthrottled'] as const)(
  'keeps owner background throttling off until the last small window closes (%s)',
  async (order) => {
    const { prepareSmallWindow, openSmallWindow } = await import('./small-window')
    let throttled = order !== 'unthrottled'
    const setBackgroundThrottling = vi.fn((next: boolean) => {
      throttled = next
    })
    const source = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
      getBackgroundThrottling: vi.fn(() => throttled),
      setBackgroundThrottling,
    })
    const owner = Object.assign(new EventEmitter(), {
      webContents: source,
      isDestroyed: () => false,
      getBounds: () => ({}),
    })
    const makeChild = () =>
      Object.assign(new EventEmitter(), {
        webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
        isDestroyed: () => false,
        setAspectRatio: vi.fn(),
        setAlwaysOnTop: vi.fn(),
        setVisibleOnAllWorkspaces: vi.fn(),
        showInactive: vi.fn(),
        getBounds: () => ({}),
        close: vi.fn(),
        destroy: vi.fn(),
      })
    fake.screen.getDisplayMatching.mockReturnValue(fake.screen.getPrimaryDisplay())
    fake.screen.getAllDisplays.mockReturnValue([fake.screen.getPrimaryDisplay()])
    const open = async () => {
      const child = makeChild()
      const frameName = await prepareSmallWindow(source as never, 1.6)
      const result = openSmallWindow(
        owner as never,
        { url: 'about:blank', frameName: frameName! },
        () => child as never,
      )
      if (result?.action !== 'allow') throw new Error('Small window unavailable')
      result.createWindow!({})
      return child
    }
    const first = await open()
    const second = await open()
    try {
      if (order === 'unthrottled') {
        expect(setBackgroundThrottling).not.toHaveBeenCalled()
        first.emit('closed')
        second.emit('closed')
        expect(setBackgroundThrottling).not.toHaveBeenCalled()
        expect(throttled).toBe(false)
        return
      }
      expect(throttled).toBe(false)
      expect(setBackgroundThrottling.mock.calls).toEqual([[false]])
      if (order === 'first-then-second') {
        first.emit('closed')
        expect(throttled).toBe(false)
        expect(setBackgroundThrottling.mock.calls).toEqual([[false]])
        second.emit('closed')
      } else {
        second.emit('closed')
        expect(throttled).toBe(false)
        expect(setBackgroundThrottling.mock.calls).toEqual([[false]])
        first.emit('closed')
      }
      expect(throttled).toBe(true)
      expect(setBackgroundThrottling.mock.calls).toEqual([[false], [true]])
    } finally {
      first.emit('closed')
      second.emit('closed')
    }
  },
)
