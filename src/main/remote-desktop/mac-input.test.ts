import { describe, expect, it, vi } from 'vitest'
import type {
  RemoteDesktopHostToPluginControl,
  RemoteDesktopInputEvent,
  RemoteDesktopModifier,
} from '@shared/remote-desktop'
import { MacInput } from './mac-input'

const start = (mapPrimaryModifier: boolean): RemoteDesktopHostToPluginControl => ({
  type: 'session.start',
  viewerId: 'v',
  mode: 'control',
  quality: 'auto',
  codec: 'h264',
  displayIndex: 0,
  mapPrimaryModifier,
})
const key = (
  code: string,
  action: 'down' | 'up' | 'press',
  ...modifiers: RemoteDesktopModifier[]
): RemoteDesktopInputEvent => ({ kind: 'key', code, action, modifiers })
const button = (
  action: 'down' | 'up' | 'click',
  ...modifiers: RemoteDesktopModifier[]
): RemoteDesktopInputEvent => ({ kind: 'mouseButton', button: 'left', action, modifiers })
const move: RemoteDesktopInputEvent = { kind: 'mouseMove', x: 0.5, y: 0.5 }

const brief = (message: RemoteDesktopHostToPluginControl): string => {
  if (message.type !== 'input') return message.type
  const { event } = message
  if (event.kind === 'zoom') return [event.kind, event.phase].join(' ')
  if (event.kind === 'key') return [event.code, event.action, ...(event.modifiers ?? [])].join(' ')
  if (event.kind === 'mouseButton') {
    return [event.button, event.action, ...(event.modifiers ?? [])].join(' ')
  }
  return event.kind
}
/** A Mac's input, and what the program got of it. */
function mac(): {
  input: MacInput
  got: { what: string; at: number }[]
  send: (...events: RemoteDesktopInputEvent[]) => Promise<string[]>
} {
  const got: { what: string; at: number }[] = []
  const input = new MacInput(async (message) => {
    got.push({ what: brief(message), at: performance.now() })
  })
  return {
    input,
    got,
    send: async (...events) => {
      got.length = 0
      await Promise.all(events.map((event) => input.send({ type: 'input', event })))
      return got.map(({ what }) => what)
    },
  }
}

describe('MacInput', () => {
  it('releases side buttons and ends an unfinished zoom exactly once on departure', async () => {
    const { input, send, got } = mac()
    await send(
      { kind: 'mouseButton', button: 'back', action: 'down' },
      { kind: 'mouseButton', button: 'forward', action: 'down' },
      { kind: 'zoom', phase: 'begin', amount: 0 },
    )
    await input.release()
    await input.release()
    expect(got.map(({ what }) => what)).toEqual([
      'back down',
      'forward down',
      'zoom begin',
      'zoom end',
      'back up',
      'forward up',
    ])
  })

  it('lets go of a modifier once its shortcut is over', async () => {
    const { send } = mac()
    expect(await send(key('KeyV', 'press', 'meta'), key('Enter', 'press'))).toEqual([
      'KeyV press meta',
      'MetaLeft up',
      'Enter press',
    ])
    expect(await send(key('KeyC', 'down', 'meta', 'shift'), key('KeyC', 'up'))).toEqual([
      'KeyC down meta shift',
      'KeyC up',
      'MetaLeft up',
      'ShiftLeft up',
    ])
    expect(await send(button('click', 'meta'), button('click'))).toEqual([
      'left click meta',
      'MetaLeft up',
      'left click',
    ])
  })

  it('gives macOS time to notice before anything else is entered', async () => {
    vi.useFakeTimers()
    try {
      const { send, got } = mac()
      const done = send(key('KeyV', 'press', 'meta'), key('Enter', 'press'), key('KeyA', 'press'))
      await vi.runAllTimersAsync()
      await done
      const [paste, up, enter, letter] = got.map(({ at }) => at)
      expect(up! - paste!).toBeLessThan(5)
      expect(enter! - up!).toBeGreaterThanOrEqual(10)
      expect(letter! - enter!).toBeLessThan(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets go of it before the next input when nobody said the key went up', async () => {
    for (const next of [key('KeyA', 'down'), move, { kind: 'text', text: 'hi' } as const]) {
      const { send } = mac()
      const [shortcut, after] = await send(key('KeyC', 'down', 'meta'), next)
      expect([shortcut, after]).toEqual(['KeyC down meta', 'MetaLeft up'])
    }
  })

  it('keeps it while its own key is down, and while something is dragged with it', async () => {
    const { send } = mac()
    expect(await send(key('MetaLeft', 'down', 'meta'), key('Tab', 'press', 'meta'), move)).toEqual([
      'MetaLeft down meta',
      'Tab press meta',
      'mouseMove',
    ])
    expect(await send(key('MetaLeft', 'up'), key('KeyA', 'press'))).toEqual([
      'MetaLeft up',
      'KeyA press',
    ])
    expect(await send(button('down', 'alt'), move, button('up', 'alt'), move)).toEqual([
      'left down alt',
      'mouseMove',
      'left up alt',
      'AltLeft up',
      'mouseMove',
    ])
  })

  it('knows that Ctrl may have been entered as Cmd', async () => {
    const copy = [key('ControlLeft', 'down', 'ctrl'), key('KeyC', 'press', 'ctrl')]
    const mapped = mac()
    await mapped.input.send(start(true))
    expect(await mapped.send(...copy)).toEqual([
      'ControlLeft down ctrl',
      'KeyC press ctrl',
      'MetaLeft up',
    ])
    const plain = mac()
    await plain.input.send(start(false))
    expect(await plain.send(...copy)).toEqual(['ControlLeft down ctrl', 'KeyC press ctrl'])
  })

  it('drops pending input for a previous display but still lets go of held keys', async () => {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const got: string[] = []
    const input = new MacInput(async (message) => {
      got.push(brief(message))
      started.resolve()
      await gate.promise
    })
    const first = input.send({ type: 'input', event: key('KeyA', 'down') })
    await started.promise
    const stale = input.send({ type: 'input', event: key('Enter', 'press') })
    const select = input.send({ type: 'session.selectDisplay', displayIndex: 1 })
    gate.resolve()
    await Promise.all([first, stale, select])
    await input.send({ type: 'input', event: button('click') })
    expect(got).toEqual(['KeyA down', 'KeyA up', 'session.selectDisplay', 'left click'])
  })

  it('lets go of everything held before the device can no longer enter anything', async () => {
    for (const message of [
      { type: 'input.releaseAll' },
      { type: 'session.setMode', mode: 'view' },
      { type: 'video.pause', paused: true },
      { type: 'session.selectDisplay', displayIndex: 1 },
      { type: 'session.setModifierMap', mapPrimaryModifier: false },
    ] satisfies RemoteDesktopHostToPluginControl[]) {
      const { input, got, send } = mac()
      await send(key('MetaLeft', 'down', 'meta'), button('down', 'meta'))
      got.length = 0
      await input.send(message)
      expect(got.map(({ what }) => what)).toEqual(['left up', 'MetaLeft up', message.type])
      got.length = 0
      await input.release()
      expect(got).toEqual([])
    }
  })
})
