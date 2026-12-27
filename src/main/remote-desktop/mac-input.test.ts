import { describe, expect, it, vi } from 'vitest'
import {
  RemoteDesktopKeyTracker,
  type RemoteDesktopHostToPluginControl,
  type RemoteDesktopInputEvent,
  type RemoteDesktopModifier,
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

  it.each(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])(
    'keeps Ctrl on captured %s repeats and maps subsequent copy and paste',
    async (code) => {
      const received: [string, boolean][] = []
      let mapping = true
      const input = new MacInput(async (message) => {
        if (message.type === 'session.start' || message.type === 'session.setModifierMap') {
          mapping = message.mapPrimaryModifier
        }
        if (message.type === 'input') received.push([brief(message), mapping])
      })
      await input.send(start(true))
      const tracker = new RemoteDesktopKeyTracker()
      const arrow = { code, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }
      const capture = { mode: 'control', captureShortcuts: true } as const
      const events = [
        ...tracker.plan('down', arrow, capture).events,
        ...tracker.plan('down', { ...arrow, repeat: true }, capture).events,
        ...tracker.plan('up', arrow, capture).events,
        key('KeyC', 'press', 'ctrl'),
        key('KeyV', 'press', 'ctrl'),
      ]
      await Promise.all(events.map((event) => input.send({ type: 'input', event })))
      expect(received).toEqual([
        [`${code} down ctrl`, false],
        [`${code} down ctrl`, false],
        [`${code} up ctrl`, false],
        ['ControlLeft up', true],
        ['KeyC press ctrl', true],
        ['MetaLeft up', true],
        ['KeyV press ctrl', true],
        ['MetaLeft up', true],
      ])
    },
  )

  it('restores the queued map after a failed arrow before applying a later choice', async () => {
    const maps: boolean[] = []
    const input = new MacInput(async (message) => {
      if (message.type === 'session.setModifierMap') maps.push(message.mapPrimaryModifier)
      if (message.type === 'input') throw new Error('Arrow write failed')
    })
    await input.send(start(true))
    const arrow = input.send({ type: 'input', event: key('ArrowUp', 'press', 'ctrl') })
    const change = input.send({ type: 'session.setModifierMap', mapPrimaryModifier: false })
    await expect(arrow).rejects.toThrow('Arrow write failed')
    await change
    expect(maps).toEqual([false, true, false])
  })

  it('leaves a held Control key alone when mapping is disabled', async () => {
    const { input, send } = mac()
    await input.send(start(false))
    expect(
      await send(
        key('ControlRight', 'down', 'ctrl'),
        key('ArrowLeft', 'press', 'ctrl', 'shift'),
        key('ControlRight', 'up'),
        key('KeyC', 'press', 'ctrl'),
      ),
    ).toEqual([
      'ControlRight down ctrl',
      'ArrowLeft press ctrl shift',
      'ShiftLeft up',
      'ControlRight up',
      'KeyC press ctrl',
      'ControlLeft up',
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
