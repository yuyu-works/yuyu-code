// What a Mac needs besides the input itself.
//
// The helper reads the session map when it drains its input queue and releases all keys on a
// map change. Leave it in literal mode and resolve Ctrl here, before queuing each event.
//
// A key or click comes with the modifiers it was pressed with. macOS takes the modifiers of the last
// event for the ones held now, and gives them to whatever is entered next: after a Cmd+V, a plain
// Enter is a Cmd+Enter. A keyboard also lets go of the modifier, so this does it too.

import type {
  RemoteDesktopHostToPluginControl,
  RemoteDesktopInputEvent,
  RemoteDesktopModifier,
  RemoteDesktopMouseButton,
} from '@shared/remote-desktop'

const KEYS: Record<RemoteDesktopModifier, readonly [string, string]> = {
  meta: ['MetaLeft', 'MetaRight'],
  ctrl: ['ControlLeft', 'ControlRight'],
  alt: ['AltLeft', 'AltRight'],
  shift: ['ShiftLeft', 'ShiftRight'],
}
const MODIFIERS = Object.keys(KEYS) as RemoteDesktopModifier[]
const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']

/**
 * How long macOS may take to notice that a modifier went up. What is entered within a millisecond
 * or two still gets it.
 */
const SETTLE_MS = 12

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

type Message = RemoteDesktopHostToPluginControl

const modifierOf = (code: string): RemoteDesktopModifier | undefined =>
  MODIFIERS.find((name) => KEYS[name].includes(code))

const keyUp = (code: string, modifiers: RemoteDesktopModifier[] = []): RemoteDesktopInputEvent => ({
  kind: 'key',
  code,
  action: 'up',
  modifiers,
})

/** What one device sends, on its way to the program that enters it. */
export class MacInput {
  /** Viewer code to the key currently down on the Mac, including its side. */
  private readonly keys = new Map<string, string>()
  private zooming = false
  private readonly buttons = new Set<RemoteDesktopMouseButton>()
  /** The modifiers macOS takes for held because the last event came with them. */
  private left = new Set<RemoteDesktopModifier>()
  private ctrlIsCommand = true
  private sending: Promise<void> = Promise.resolve()
  private settledAt = 0
  private generation = 0

  constructor(private readonly write: (message: Message) => Promise<void>) {}

  cancelPendingInput(): void {
    this.generation++
  }

  /** Sends `message` with what it needs, after everything before it. */
  send(message: Message): Promise<void> {
    if (message.type === 'session.selectDisplay') this.cancelPendingInput()
    return this.queue(this.plan(message))
  }

  /** Lets go of everything that is held. */
  release(): Promise<void> {
    return this.queue(this.releaseAll())
  }

  private queue(messages: Message[]): Promise<void> {
    const generation = this.generation
    const sent = this.sending.then(async () => {
      for (const message of messages) {
        const event = message.type === 'input' ? message.event : null
        const left = this.settledAt - performance.now()
        if (event && left > 0) await delay(left)
        if (
          generation !== this.generation &&
          event &&
          !('action' in event && event.action === 'up') &&
          !(event.kind === 'zoom' && event.phase === 'end')
        )
          continue
        await this.write(message)
        if (event?.kind === 'key' && event.action !== 'down' && modifierOf(event.code)) {
          this.settledAt = performance.now() + SETTLE_MS
        }
      }
    })
    this.sending = sent.catch(() => {})
    return sent
  }

  private plan(message: Message): Message[] {
    switch (message.type) {
      case 'input':
        return this.enter(message.event).map((event) => ({ type: 'input', event }))
      case 'session.start':
        this.ctrlIsCommand = message.mapPrimaryModifier
        return [{ ...message, mapPrimaryModifier: false }]
      case 'session.setModifierMap': {
        const released = this.releaseAll()
        this.ctrlIsCommand = message.mapPrimaryModifier
        return [...released, { ...message, mapPrimaryModifier: false }]
      }
      case 'input.releaseAll':
      case 'session.selectDisplay':
        return [...this.releaseAll(), message]
      // Once it only watches, nothing it sends is entered.
      case 'session.setMode':
        return message.mode === 'view' ? [...this.releaseAll(), message] : [message]
      case 'video.pause':
        return message.paused ? [...this.releaseAll(), message] : [message]
      default:
        return [message]
    }
  }

  private releaseAll(): Message[] {
    const events: RemoteDesktopInputEvent[] = [
      ...[...this.buttons].map((button): RemoteDesktopInputEvent => ({
        kind: 'mouseButton',
        button,
        action: 'up',
      })),
      ...this.lift(),
      ...[...this.keys.values()].reverse().map((code) => keyUp(code)),
    ]
    if (this.zooming) events.unshift({ kind: 'zoom', phase: 'end', amount: 0 })
    this.zooming = false
    this.buttons.clear()
    this.keys.clear()
    this.left.clear()
    return events.map((event) => ({ type: 'input', event }))
  }

  private enter(raw: RemoteDesktopInputEvent): RemoteDesktopInputEvent[] {
    const before: RemoteDesktopInputEvent[] = []
    const event = this.mapControl(raw, before)
    const own = new Set('modifiers' in event ? event.modifiers : [])
    if (own.size === 0 && this.startsAnew(event)) before.push(...this.lift())
    this.track(raw, event)
    if (own.size > 0) this.left = own
    const over = (event.kind === 'key' || event.kind === 'mouseButton') && event.action !== 'down'
    return [...before, event, ...(over ? this.lift(own.has('ctrl')) : [])]
  }

  private mapControl(
    event: RemoteDesktopInputEvent,
    before: RemoteDesktopInputEvent[],
  ): RemoteDesktopInputEvent {
    if (event.kind === 'key' && event.literal) {
      const key = { ...event }
      delete key.literal
      return key
    }
    if (!this.ctrlIsCommand || (event.kind !== 'key' && event.kind !== 'mouseButton')) return event
    const code = event.kind === 'key' ? event.code : ''
    const named = event.modifiers ?? []
    if (!named.includes('ctrl') && !KEYS.ctrl.includes(code)) return event
    const held = KEYS.ctrl.find((key) => this.keys.has(key))
    // Ctrl+Arrow controls Spaces and Mission Control. Keep that key through repeats and releases
    // until the viewer starts a different shortcut or lets go of Ctrl itself.
    let command = !ARROWS.includes(code)
    if (held && (event.action === 'up' || modifierOf(code))) command = this.keys.get(held) !== held
    if (named.includes('meta') || KEYS.meta.some((key) => this.keys.has(key))) command = false
    const modifiers = command ? named.map((name) => (name === 'ctrl' ? 'meta' : name)) : named
    const mapped = (ctrl: string): string => {
      if (!command) return ctrl
      return ctrl === 'ControlRight' ? 'MetaRight' : 'MetaLeft'
    }

    // An explicit Ctrl down can precede the captured arrow. Change only that held key.
    if (held && named.includes('ctrl') && event.action !== 'up') {
      for (const ctrl of KEYS.ctrl) {
        const down = this.keys.get(ctrl)
        const next = mapped(ctrl)
        if (!down || down === next) continue
        before.push(
          keyUp(
            down,
            named.filter((name) => name !== 'ctrl'),
          ),
        )
        before.push({ kind: 'key', code: next, action: 'down', modifiers })
        this.keys.set(ctrl, next)
      }
    }
    if (event.kind === 'key' && KEYS.ctrl.includes(code)) {
      return { ...event, code: this.keys.get(code) ?? mapped(code), modifiers }
    }
    return command ? { ...event, modifiers } : event
  }

  /**
   * Whether nothing that is still held can have to do with it. Browsers on a Mac do not say when a
   * key is let go of while Cmd is down, so a shortcut may be over without a word.
   */
  private startsAnew(event: RemoteDesktopInputEvent): boolean {
    if (event.kind === 'mouseMove' || event.kind === 'mouseMoveRel') {
      if (this.left.has('ctrl') && ARROWS.some((code) => this.keys.has(code))) return false
      return this.buttons.size === 0
    }
    return !('action' in event && event.action === 'up')
  }

  private track(raw: RemoteDesktopInputEvent, event: RemoteDesktopInputEvent): void {
    if (event.kind === 'zoom') this.zooming = event.phase !== 'end'
    if (event.kind === 'mouseButton') {
      if (event.action === 'down') this.buttons.add(event.button)
      else this.buttons.delete(event.button)
    }
    if (event.kind !== 'key' || raw.kind !== 'key') return
    if (event.action === 'down') this.keys.set(raw.code, event.code)
    else this.keys.delete(raw.code)
    // macOS takes back the modifier of a modifier key that goes up.
    const modifier = modifierOf(event.code)
    if (modifier && event.action !== 'down') this.left.delete(modifier)
  }

  /** Lets go of the modifiers that came with an event, except where their key is down. */
  private lift(ctrlReported = false): RemoteDesktopInputEvent[] {
    if (!this.left.size) return []
    const held = new Set(this.keys.values())
    // A repeated down reuses the first down's modifiers. Releasing another arrow must not
    // lift the implicit Ctrl out from under it.
    const over = [...this.left].filter((name) => {
      if (name === 'ctrl' && ctrlReported && ARROWS.some((code) => held.has(code))) return false
      return !KEYS[name].some((code) => held.has(code))
    })
    for (const name of over) this.left.delete(name)
    // The helper treats a missing modifier on key-up as a missed release.
    return over.map((name) => keyUp(KEYS[name][0], [...this.left]))
  }
}
