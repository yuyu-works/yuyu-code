import { describe, expect, it, vi } from 'vitest'
import {
  RemoteDesktopKeyTracker,
  sanitizeRemoteDesktopInputEvent,
  type RemoteDesktopHostToPluginControl,
  type RemoteDesktopInputEvent,
  type RemoteDesktopModifier,
} from '@shared/remote-desktop'
import { shortcutEvents } from '@shared/remote-desktop-shortcuts'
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
  it.each(['Space', 'KeyW'])(
    'keeps Ctrl+%s literal without changing physical Ctrl mapping',
    async (code) => {
      const { input, send } = mac()
      await input.send(start(true))
      const events = shortcutEvents({ code, modifiers: ['ctrl'] }).map((event) =>
        sanitizeRemoteDesktopInputEvent({ ...event, literal: true })!,
      )
      expect(await send(...events)).toEqual([
        'ControlLeft down ctrl',
        code + ' down ctrl',
        code + ' up ctrl',
        'ControlLeft up',
      ])
      expect(await send(key('KeyC', 'press', 'ctrl'))).toEqual(['KeyC press meta', 'MetaLeft up'])
    },
  )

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
    'keeps Ctrl on held %s through delayed repeats and maps subsequent copy and paste',
    async (code) => {
      // The helper queues a release on every map change and reads the map at injection time.
      const pending: RemoteDesktopHostToPluginControl[] = []
      let mapping = true
      const input = new MacInput(async (message) => {
        if (message.type === 'session.start' || message.type === 'session.setModifierMap') {
          if (message.type === 'session.setModifierMap' && mapping !== message.mapPrimaryModifier) {
            pending.push({ type: 'input.releaseAll' })
          }
          mapping = message.mapPrimaryModifier
        } else pending.push(message)
      })
      await input.send(start(true))
      const tracker = new RemoteDesktopKeyTracker()
      const arrow = { code, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }
      const capture = { mode: 'control', captureShortcuts: true } as const
      const events = [
        key('KeyA', 'down'),
        ...tracker.plan('down', arrow, capture).events,
        move,
        ...tracker.plan('down', { ...arrow, repeat: true }, capture).events,
        ...tracker.plan('up', arrow, capture).events,
        key('KeyA', 'up'),
        key('KeyC', 'press', 'ctrl'),
        key('KeyV', 'press', 'ctrl'),
      ]
      await Promise.all(events.map((event) => input.send({ type: 'input', event })))
      // Drain only after the last write, when a temporary mapping would already be gone.
      const injected = pending.map((message) => {
        if (message.type !== 'input' || message.event.kind !== 'key') return brief(message)
        const { code, action, modifiers = [] } = message.event
        const flags = modifiers.map((mod) => (mapping && mod === 'ctrl' ? 'meta' : mod))
        return [code, action, ...flags].join(' ')
      })
      expect(injected).toEqual([
        'KeyA down',
        `${code} down ctrl`,
        'mouseMove',
        `${code} down ctrl`,
        `${code} up ctrl`,
        'ControlLeft up',
        'KeyA up',
        'KeyC press meta',
        'MetaLeft up',
        'KeyV press meta',
        'MetaLeft up',
      ])
      expect(mapping).toBe(false)
    },
  )

  it.each(['Left', 'Right'])(
    'keeps Control%s down across arrows until its own release',
    async (side) => {
      const { input, send } = mac()
      await input.send(start(true))
      const control = `Control${side}`
      const command = `Meta${side}`
      expect(
        await send(
          key(control, 'down', 'ctrl'),
          key('ArrowRight', 'down', 'ctrl'),
          key('ArrowRight', 'down', 'ctrl'),
          key('ArrowRight', 'up', 'ctrl'),
          key('ArrowUp', 'press', 'ctrl'),
          key(control, 'up'),
        ),
      ).toEqual([
        `${command} down meta`,
        `${command} up`,
        `${control} down ctrl`,
        'ArrowRight down ctrl',
        'ArrowRight down ctrl',
        'ArrowRight up ctrl',
        'ArrowUp press ctrl',
        `${control} up`,
      ])
    },
  )

  it('maps a held Ctrl back for copy, and releases the key actually sent', async () => {
    const { input, send } = mac()
    await input.send(start(true))
    expect(
      await send(
        key('ControlRight', 'down', 'ctrl'),
        key('ArrowLeft', 'press', 'ctrl'),
        key('KeyC', 'press', 'ctrl'),
        key('ControlRight', 'up'),
      ),
    ).toEqual([
      'MetaRight down meta',
      'MetaRight up',
      'ControlRight down ctrl',
      'ArrowLeft press ctrl',
      'ControlRight up',
      'MetaRight down meta',
      'KeyC press meta',
      'MetaRight up',
    ])
  })

  it('keeps Ctrl while another arrow repeats and lets go on a display switch', async () => {
    const { input, send, got } = mac()
    await input.send(start(true))
    await send(
      key('ArrowUp', 'down', 'ctrl'),
      key('ArrowRight', 'down', 'ctrl'),
      key('ArrowRight', 'up', 'ctrl'),
      key('ArrowUp', 'down', 'ctrl'),
    )
    await input.send({ type: 'session.selectDisplay', displayIndex: 1 })
    await input.release()
    expect(got.map(({ what }) => what)).toEqual([
      'ArrowUp down ctrl',
      'ArrowRight down ctrl',
      'ArrowRight up ctrl',
      'ArrowUp down ctrl',
      'ControlLeft up',
      'ArrowUp up',
      'session.selectDisplay',
    ])
  })

  it('keeps both modifiers when the viewer holds Command and Ctrl together', async () => {
    const { input, send } = mac()
    await input.send(start(true))
    expect(
      await send(
        key('MetaLeft', 'down', 'meta'),
        key('ControlLeft', 'down', 'meta', 'ctrl'),
        key('ArrowRight', 'press', 'meta', 'ctrl'),
        key('ControlLeft', 'up', 'meta'),
        key('MetaLeft', 'up'),
      ),
    ).toEqual([
      'MetaLeft down meta',
      'ControlLeft down meta ctrl',
      'ArrowRight press meta ctrl',
      'ControlLeft up meta',
      'MetaLeft up',
    ])
  })

  it('resolves each queued shortcut before later changes to the viewer setting', async () => {
    const received: string[] = []
    const input = new MacInput(async (message) => {
      if ('mapPrimaryModifier' in message) expect(message.mapPrimaryModifier).toBe(false)
      else received.push(brief(message))
    })
    const click = { type: 'input', event: button('click', 'ctrl') } as const
    await Promise.all([
      input.send(start(true)),
      input.send(click),
      input.send({ type: 'session.setModifierMap', mapPrimaryModifier: false }),
      input.send(click),
      input.send({ type: 'session.setModifierMap', mapPrimaryModifier: true }),
      input.send({ type: 'input', event: key('KeyV', 'press', 'ctrl') }),
    ])
    expect(received).toEqual([
      'left click meta',
      'MetaLeft up',
      'left click ctrl',
      'ControlLeft up',
      'KeyV press meta',
      'MetaLeft up',
    ])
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
      // A key-up with no flags also tells the helper that Ctrl was released.
      'ShiftLeft up ctrl',
      'ControlRight up',
      'KeyC press ctrl',
      'ControlLeft up',
    ])
  })

  it('knows that Ctrl may have been entered as Cmd', async () => {
    const copy = [
      key('ControlLeft', 'down', 'ctrl'),
      key('KeyC', 'press', 'ctrl'),
      key('ControlLeft', 'up'),
    ]
    const mapped = mac()
    await mapped.input.send(start(true))
    expect(await mapped.send(...copy)).toEqual([
      'MetaLeft down meta',
      'KeyC press meta',
      'MetaLeft up',
    ])
    const plain = mac()
    await plain.input.send(start(false))
    expect(await plain.send(...copy)).toEqual([
      'ControlLeft down ctrl',
      'KeyC press ctrl',
      'ControlLeft up',
    ])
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
