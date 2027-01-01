// Muting the remote computer's own speakers, from the viewer's real menu to a host that is played
// by the test. Nothing here makes a sound.
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  RemoteDesktopMode,
  RemoteDesktopViewerInbound,
  RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import type { MuteStatus } from '@shared/remote-desktop-mute'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { RemoteDesktopViewer } from '@renderer/features/remote-desktop/remote-desktop-viewer'
import * as sessions from '@renderer/stores/remote-desktop-sessions'
import { useWebHostStore } from '@renderer/stores/web-host'
import { seedStores, settle } from './fixtures'

const MUTES = ['audio.listen', 'audio.mute']
const ITEM = 'Mute remote computer'
const LOCAL = /Someone there changed the sound/
const UNSUPPORTED = /can’t be muted on its own/
const DENIED = /Take control to mute/

const home = {
  id: 'home',
  name: 'Home',
  platform: null,
  version: null,
  address: null,
  connection: { state: 'online', peer: true } as const,
  lastOnlineAt: null,
  device: { id: null, name: 'Here' },
}
const kettu = window.kettu
const initialHome = useWebHostStore.getState().host
const closePlayer = vi.fn(async () => {})
const choices = new Map<string, boolean>()
const soundPreference = vi.fn(async (id: string, value: boolean | null, mute?: true) => {
  const key = mute ? `mute ${id}` : id
  if (value !== null) choices.set(key, value)
  return choices.get(key) === true
})

/** One connection as the viewer opened it. */
interface Line {
  emit(message: RemoteDesktopViewerInbound): void
  listening: boolean
  sent: RemoteDesktopViewerToHostControl[]
}
let lines: Line[] = []
const line = () => lines.at(-1)!
const asked = (from = line()) =>
  from.sent.flatMap((message) => (message.type === 'audio.mute' ? [message.on] : []))

beforeEach(() => {
  seedStores()
  lines = []
  choices.clear()
  localStorage.clear()
  soundPreference.mockClear()
  closePlayer.mockClear()
  vi.stubGlobal(
    'AudioDecoder',
    class {
      static async isConfigSupported() {
        return { supported: true }
      }
    },
  )
  vi.stubGlobal('Worker', class {})
  vi.stubGlobal('AudioWorkletNode', class {})
  vi.stubGlobal(
    'AudioContext',
    class {
      resume = async () => {}
      close = closePlayer
      audioWorklet = { addModule: () => new Promise<void>(() => {}) }
    },
  )
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, key) =>
        key === 'remoteDesktop' ? { soundPreference } : Reflect.get(target, key),
    }),
  })
  sessions.resetRemoteDesktopSessionsForTest({
    openBinaryViewer: () => {
      const listeners = new Set<(message: RemoteDesktopViewerInbound) => void>()
      const opened: Line = {
        emit: (message) => {
          for (const listener of listeners) listener(message)
        },
        listening: false,
        sent: [],
      }
      lines.push(opened)
      return {
        send: (message) => void opened.sent.push(message),
        listen: (on) => void (opened.listening = on),
        onMessage: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        close() {},
      }
    },
    supportsWebCodecs: () => false,
    request: vi.fn().mockResolvedValue({}),
    subscribe: () => () => {},
  })
})

afterEach(() => {
  cleanup()
  sessions.resetRemoteDesktopSessionsForTest()
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
  useWebHostStore.setState({ host: initialHome })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const ready = (capabilities = MUTES, mode: RemoteDesktopMode = 'control') =>
  ({
    type: 'control',
    message: {
      type: 'session.ready',
      viewerId: 'v',
      mode,
      codec: 'jpeg',
      hardware: false,
      width: 800,
      height: 600,
      displays: [],
      activeDisplayIndex: 0,
      capabilities,
    },
  }) satisfies RemoteDesktopViewerInbound

async function host(...messages: RemoteDesktopViewerInbound[]) {
  await act(async () => {
    for (const message of messages) line().emit(message)
  })
}

/** What the host tells this viewer about its speakers, first of all when it begins to listen. */
const tell = (state: MuteStatus['state'], requested: boolean, denied?: true) =>
  host({
    type: 'control',
    message: { type: 'audio.mute.state', state, requested, ...(denied ? { denied } : {}) },
  })

const live = (viewerId: string) =>
  ({ type: 'phase', phase: 'live', routeKind: 'direct', viewerId }) as const

const mode = (next: RemoteDesktopMode) =>
  host({
    type: 'control',
    message: { type: 'mode.changed', viewerId: 'v', mode: next, activeController: null },
  })

async function open(
  capabilities = MUTES,
  hostId: string | null = 'studio',
  initialMode: RemoteDesktopMode = 'control',
) {
  const page = render(
    <TooltipProvider>
      <RemoteDesktopViewer hostId={hostId} name="Studio" routeKind="direct" />
    </TooltipProvider>,
  )
  await host(ready(capabilities, initialMode), live('one'))
  await settle()
  return page
}

/** Whether the real styles show the menu's button in a bar with room for everything. */
function moreDisplay() {
  const file = '../features/remote-desktop/remote-desktop-viewer.css'
  const css = readFileSync(new URL(file, import.meta.url), 'utf8')
  const { unmount } = render(<style>{css}</style>)
  const { display } = getComputedStyle(document.querySelector('.k-rd-bar-more')!)
  unmount()
  return display
}

const button = (name: string) => screen.getByRole('button', { name })
const listen = () => fireEvent.click(button('Listen to the remote computer'))
const more = () => screen.queryByRole('menu') ?? null

/** The item in the open menu, opening it first when there is anything in it. */
async function item() {
  if (!more()) {
    fireEvent.keyDown(button('More'), { key: 'ArrowDown' })
    await settle()
  }
  const menu = more()
  return menu && within(menu).queryByRole('menuitemcheckbox', { name: ITEM })
}
const lit = async () => (await item())?.getAttribute('aria-checked')

async function listening(saved = false) {
  if (saved) {
    choices.set('studio', true)
    choices.set('mute studio', true)
  }
  const page = await open()
  if (!saved) listen()
  expect(line().listening).toBe(true)
  await tell('off', false)
  return page
}

it('leaves a computer without the capability as it was', async () => {
  choices.set('mute studio', true)
  await open(['audio.listen'])
  listen()
  await tell('off', false)
  expect(line().listening).toBe(true)
  expect(await item()).toBeNull()
  expect(moreDisplay()).toBe('none')
  expect(soundPreference.mock.calls.every(([, , mute]) => !mute)).toBe(true)
  await mode('view')
  await mode('control')
  expect(asked()).toEqual([])
})

it('mutes and unmutes from the menu, following only what the host says was requested', async () => {
  await open()
  listen()
  // A wide bar has nothing else for the menu, so its button has to come with the item.
  expect(moreDisplay()).toBe('inline-flex')
  await tell('off', false)
  expect(await lit()).toBe('false')
  expect(asked()).toEqual([])

  fireEvent.click((await item())!)
  fireEvent.click((await item())!)
  expect(asked()).toEqual([true])
  expect(choices.has('mute studio')).toBe(false)
  expect(await lit()).toBe('false')
  // The speakers can go quiet a little later than the host takes the request.
  await tell('off', true)
  expect(await lit()).toBe('true')
  expect(choices.get('mute studio')).toBe(true)
  await tell('on', true)
  expect(await lit()).toBe('true')

  fireEvent.click((await item())!)
  fireEvent.click((await item())!)
  expect(asked()).toEqual([true, false])
  expect(choices.get('mute studio')).toBe(false)
  expect(await lit()).toBe('true')
  await tell('on', false)
  expect(await lit()).toBe('false')
  expect(choices.get('mute studio')).toBe(false)
  expect(screen.queryByText(LOCAL)).toBeNull()
})

it.each(['local', 'unsupported'] as const)('leaves a spectator alone on %s', async (state) => {
  choices.set('studio', true)
  choices.set('mute studio', true)
  await open(MUTES, 'studio', 'view')
  expect(line().listening).toBe(true)
  await tell(state, false)
  expect(screen.queryByText(LOCAL)).toBeNull()
  expect(screen.queryByText(UNSUPPORTED)).toBeNull()
  expect(choices.get('mute studio')).toBe(true)
  expect(asked()).toEqual([])
  await mode('control')
  if (state === 'local') {
    expect(asked()).toEqual([true])
    await tell('local', false)
    expect(screen.queryByText(LOCAL)).toBeNull()
    expect(choices.get('mute studio')).toBe(true)
    await tell('local', true)
    expect(await lit()).toBe('true')
    expect(asked()).toEqual([true])
  } else {
    expect(await item()).toBeNull()
    expect(asked()).toEqual([])
  }
})

it.each(['local', 'unsupported'] as const)(
  'ignores %s after control leaves before the old check mark clears',
  async (state) => {
    await listening(true)
    await tell('on', true)
    await mode('view')
    await tell(state, false)
    expect(screen.queryByText(LOCAL)).toBeNull()
    expect(screen.queryByText(UNSUPPORTED)).toBeNull()
    expect(choices.get('mute studio')).toBe(true)
  },
)

it('keeps a new request pending across an earlier local change', async () => {
  await listening()
  fireEvent.click((await item())!)
  await tell('local', false)
  expect(screen.queryByText(LOCAL)).toBeNull()
  expect(choices.has('mute studio')).toBe(false)
  expect(await lit()).toBe('false')
  fireEvent.click((await item())!)
  expect(asked()).toEqual([true])
  await tell('local', true)
  expect(await lit()).toBe('true')
  expect(choices.get('mute studio')).toBe(true)
  await tell('on', true)
  expect(await lit()).toBe('true')
  expect(screen.queryByText(LOCAL)).toBeNull()
})

it.each(['listen', 'move'])(
  'waits for the first status after %s before sending a click',
  async (event) => {
    await open()
    listen()
    if (event === 'move') {
      await tell('off', false)
      await host(ready(), live('two'))
    }
    expect(moreDisplay()).toBe('inline-flex')
    expect(await lit()).toBe('false')
    fireEvent.click((await item())!)
    expect(asked()).toEqual([])
    expect(choices.has('mute studio')).toBe(false)
    await tell('off', false)
    await tell('off', false)
    expect(asked()).toEqual([true])
    expect(screen.queryByText(DENIED)).toBeNull()
    await tell('on', true)
    expect(await lit()).toBe('true')
    expect(choices.get('mute studio')).toBe(true)
  },
)

it('does not reopen More when control returns', async () => {
  await listening()
  expect(await item()).not.toBeNull()
  expect(more()).not.toBeNull()
  await mode('view')
  await settle()
  expect(more()).toBeNull()
  await mode('control')
  await settle()
  expect(more()).toBeNull()
  expect(await item()).not.toBeNull()
})

it('ignores states it does not know', async () => {
  await listening()
  await tell('bogus' as never, true)
  expect(await lit()).toBe('false')
})

it('keeps playing here and keeps control while the remote computer is muted', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage() {},
    clearRect() {},
  } as never)
  await listening()
  fireEvent.click((await item())!)
  await tell('on', true)
  fireEvent.keyDown((await item())!, { key: 'Escape' })
  await settle()
  expect(button('Stop listening').getAttribute('aria-pressed')).toBe('true')
  expect(line().listening).toBe(true)
  expect(closePlayer).not.toHaveBeenCalled()
  await host({
    type: 'video',
    packet: {
      kind: 'jpeg',
      displayIndex: 0,
      cursorIncluded: false,
      hardwareEncoded: false,
      seq: 1,
      timestampUs: 1,
      width: 800,
      height: 600,
      payload: new Uint8Array([255, 216, 255, 217]),
    },
  })
  await settle()
  const before = line().sent.length
  const key = new KeyboardEvent('keydown', { code: 'KeyA', key: 'a' })
  act(() => void sessions.sendRemoteDesktopKeyEvent('studio', 'down', key))
  expect(line().sent.slice(before)).toMatchObject([
    { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'down' } },
  ])
  expect(line().sent.some((message) => message.type === 'video.pause')).toBe(false)
})

it('goes away with the sound, and mutes again once the sound is back', async () => {
  await listening()
  fireEvent.click((await item())!)
  await tell('on', true)
  fireEvent.keyDown((await item())!, { key: 'Escape' })
  await settle()
  fireEvent.click(button('Stop listening'))
  await settle()
  expect(await item()).toBeNull()
  listen()
  await settle()
  expect(await lit()).toBe('false')
  expect(asked()).toEqual([true])
  await tell('off', false)
  expect(asked()).toEqual([true, true])
  await tell('off', false)
  expect(asked()).toEqual([true, true])
})

it('goes away without control, and mutes again once control is back', async () => {
  await listening(true)
  expect(asked()).toEqual([true])
  await tell('on', true)
  expect(await lit()).toBe('true')
  // The host withdraws the request before it reports the new mode.
  await tell('off', false)
  await mode('view')
  await settle()
  expect(await item()).toBeNull()
  expect(asked()).toEqual([true])
  await mode('control')
  expect(asked()).toEqual([true, true])
  expect(await lit()).toBe('false')
  await tell('on', true)
  await mode('control')
  expect(await lit()).toBe('true')
  expect(asked()).toEqual([true, true])
})

it('never mutes a computer on its own when that was not chosen there', async () => {
  choices.set('studio', true)
  choices.set('mute office', true)
  await open()
  await tell('off', false)
  await mode('view')
  await mode('control')
  expect(await lit()).toBe('false')
  expect(asked()).toEqual([])
})

it('gives up once someone at the remote computer changes the sound', async () => {
  await listening(true)
  await tell('on', true)
  vi.useFakeTimers()
  await tell('local', false)
  expect(screen.getAllByText(LOCAL)).toHaveLength(1)
  await act(async () => vi.advanceTimersByTime(8_000))
  vi.useRealTimers()
  expect(await lit()).toBe('false')
  expect(screen.queryByText(LOCAL)).toBeNull()
  expect(choices.get('mute studio')).toBe(false)
  await mode('view')
  await mode('control')
  await tell('local', false)
  expect(asked()).toEqual([true])

  fireEvent.click((await item())!)
  expect(asked()).toEqual([true, true])
  expect(choices.get('mute studio')).toBe(false)
  // The speakers still have to go quiet when the host takes the new request.
  await tell('local', true)
  expect(await lit()).toBe('true')
  expect(choices.get('mute studio')).toBe(true)
  await tell('on', true)
  expect(await lit()).toBe('true')
  expect(screen.queryByText(LOCAL)).toBeNull()
})

it('does not retry a first mute that was never accepted on reconnect', async () => {
  await listening()
  fireEvent.click((await item())!)
  await tell('unsupported', false)
  expect(screen.getAllByText(UNSUPPORTED)).toHaveLength(1)
  expect(await item()).toBeNull()
  expect(asked()).toEqual([true])
  expect(choices.has('mute studio')).toBe(false)
  act(() => sessions.reconnectRemoteDesktopSession('studio'))
  await settle()
  await host(ready(), live('two'))
  await settle()
  expect(lines).toHaveLength(2)
  expect(line().listening).toBe(true)
  await tell('off', false)
  expect(asked()).toEqual([])
  await tell('unsupported', false)
  expect(screen.queryByText(UNSUPPORTED)).toBeNull()
})

it('says once that the computer cannot be muted, and hides the item for this connection', async () => {
  await listening()
  fireEvent.click((await item())!)
  await tell('off', true)
  await tell('unsupported', false)
  expect(screen.getAllByText(UNSUPPORTED)).toHaveLength(1)
  expect(await item()).toBeNull()
  expect(choices.get('mute studio')).toBe(true)
  await host(ready())
  expect(await item()).toBeNull()
  await tell('unsupported', false)
  expect(screen.getAllByText(UNSUPPORTED)).toHaveLength(1)
  expect(asked()).toEqual([true])
})

it('says that control is needed when the host refuses', async () => {
  await listening()
  fireEvent.click((await item())!)
  await tell('off', false, true)
  expect(screen.getAllByText(DENIED)).toHaveLength(1)
  expect(await lit()).toBe('false')
  expect(asked()).toEqual([true])
  await mode('view')
  await mode('control')
  expect(asked()).toEqual([true])
  expect(choices.has('mute studio')).toBe(false)
})

it('takes its notice away by itself', async () => {
  await listening(true)
  await tell('on', true)
  vi.useFakeTimers()
  await tell('local', false)
  await act(async () => vi.advanceTimersByTime(7_999))
  expect(screen.queryByText(LOCAL)).not.toBeNull()
  await act(async () => vi.advanceTimersByTime(1))
  expect(screen.queryByText(LOCAL)).toBeNull()
  await tell('local', false)
  expect(screen.queryByText(LOCAL)).toBeNull()
})

it('stays in step when only the picture changes, the route improves or the viewer reconnects', async () => {
  await listening(true)
  await tell('on', true)
  // A new picture quality answers on the same line, where the request still stands.
  await host(ready())
  expect(await lit()).toBe('true')
  expect(asked()).toEqual([true])

  // The sound reopens on the better line, where nobody has asked yet.
  await host(ready(), live('two'))
  expect(await lit()).toBe('false')
  expect(asked()).toEqual([true])
  await tell('off', false)
  expect(asked()).toEqual([true, true])
  await tell('on', true)
  expect(await lit()).toBe('true')
  await tell('off', false)
  expect(asked()).toEqual([true, true])

  act(() => sessions.reconnectRemoteDesktopSession('studio'))
  await settle()
  expect(lines).toHaveLength(2)
  expect(document.querySelector('header')!.hasAttribute('data-more')).toBe(false)
  await host(ready(), live('three'))
  await settle()
  expect(line().listening).toBe(true)
  expect(asked()).toEqual([])
  await tell('off', false)
  expect(asked()).toEqual([true])
  await tell('on', true)
  expect(await lit()).toBe('true')
})

it('remembers the choice per computer in the browser, next to the sound', async () => {
  useWebHostStore.setState({ host: home })
  const first = await open(MUTES, null)
  listen()
  await tell('off', false)
  fireEvent.click((await item())!)
  expect(localStorage.getItem('rd.mute.home')).toBeNull()
  await tell('on', true)
  expect({ ...localStorage }).toMatchObject({ 'rd.sound.home': '1', 'rd.mute.home': '1' })
  expect(soundPreference).not.toHaveBeenCalled()
  first.unmount()
  sessions.disconnectRemoteDesktopSession(null, 'user')

  await open(MUTES, null)
  expect(line().listening).toBe(true)
  await tell('off', false)
  expect(asked()).toEqual([true])
  await tell('local', false)
  expect(localStorage.getItem('rd.mute.home')).toBe('1')
  expect(screen.queryByText(LOCAL)).toBeNull()
  await tell('local', true)
  expect(await lit()).toBe('true')
  await tell('local', false)
  expect(localStorage.getItem('rd.mute.home')).toBe('0')
})
