import {
  isRemoteDesktopCursorShape,
  sanitizeRemoteDesktopInputEvent,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopViewerToHostControl as Control,
} from './remote-desktop'
import { wholeJson } from './whole-text'

interface Clock {
  now(): number
  after(ms: number, run: () => void): () => void
}

const LIMIT = 1000
const COUNT = 8
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

function encode(value: unknown): Uint8Array {
  return encoder.encode(wholeJson(JSON.stringify(value)))
}

function decode(data: Uint8Array): unknown {
  if (data.length > LIMIT) return
  try {
    return JSON.parse(decoder.decode(data))
  } catch {
    return
  }
}

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0
}

// The counter belongs to the control stream and outlives individual media connections.
class Copies {
  protected n?: number
  protected open = false
  private timers: (() => void)[] = []

  constructor(
    protected readonly clock: Clock,
    private readonly send: (data: Uint8Array) => void,
  ) {}

  setOpen(open: boolean): void {
    this.open = open
    if (open) this.n ??= 0
    else this.repeat()
  }

  protected repeat(data?: Uint8Array): void {
    for (const stop of this.timers.splice(0)) stop()
    if (!data || data.length > LIMIT) return
    this.timers = [20, 50, 100].map((ms) => this.clock.after(ms, () => this.send(data)))
    this.send(data)
  }
}

const barriers = new Set<Control['type']>([
  'clipboard',
  'clipboard.target',
  'clipboard.cancel',
  'input.releaseAll',
  'session.setMode',
  'session.takeOver',
  'session.selectDisplay',
  'video.pause',
])

type Copy = { n: number; after: number; event: unknown }

export class InputCopies extends Copies {
  private after = 0
  private buttons = new Set<string>()
  private recent: { at: number; move: boolean; copy: Copy }[] = []

  /** Pass the result to the reliable writer, even when it will coalesce moves. */
  take(message: Control): Control & { n?: number } {
    if (message.type !== 'input' && !barriers.has(message.type)) return message
    const event = message.type === 'input' ? message.event : undefined
    if (message.type === 'input.releaseAll') this.buttons.clear()
    if (event?.kind === 'mouseButton') {
      if (event.action === 'down') this.buttons.add(event.button)
      if (event.action === 'up') this.buttons.delete(event.button)
    }
    if (this.n === undefined) return message
    const n = ++this.n
    const after = this.after
    const move = event?.kind === 'mouseMove'
    // Even a move must wait for proof that all earlier, unnumbered writes arrived.
    if (n === 1 || !move) this.after = n
    if (event && n > 1 && this.open) {
      const at = this.clock.now()
      this.recent = this.recent.filter(
        (r) => at - r.at < 100 && (!move || this.buttons.size || !r.move),
      )
      this.recent.push({ at, move, copy: { n, after, event } })
      if (this.recent.length > COUNT) this.recent.shift()
      this.repeat(this.packet())
    }
    return { ...message, n }
  }

  private packet(): Uint8Array | undefined {
    while (this.recent.length) {
      const data = encode(this.recent.map((r) => r.copy))
      if (data.length <= LIMIT) return data
      this.recent.shift()
    }
  }
}

function validCopy(value: unknown): value is Copy {
  if (!value || typeof value !== 'object' || !('event' in value)) return false
  const c = value as Partial<Copy> & { type?: unknown }
  return (
    (c.type === undefined || c.type === 'input') &&
    positive(c.n) &&
    positive(c.after) &&
    c.after < c.n &&
    sanitizeRemoteDesktopInputEvent(c.event) !== null
  )
}

export class InputGate {
  private applied = 0
  private held = new Map<number, Copy>()

  constructor(private readonly apply: (message: Record<string, unknown>) => void) {}

  discardPending(): void {
    this.held.clear()
  }

  reliable(message: Record<string, unknown>): void {
    if (message.n === undefined) return this.apply(message)
    const { n, ...control } = message
    if (!positive(n) || n <= this.applied) return
    this.applied = n
    this.apply(control)
    this.release()
  }

  copies(data: Uint8Array): void {
    const batch = decode(data)
    if (!Array.isArray(batch) || batch.length > COUNT || !batch.every(validCopy)) return
    for (const copy of batch) {
      if (copy.n > this.applied && !this.held.has(copy.n) && this.held.size < 64)
        this.held.set(copy.n, copy)
    }
    this.release()
  }

  private release(): void {
    for (const { n, after, event } of [...this.held.values()].sort((a, b) => a.n - b.n)) {
      if (n > this.applied && after <= this.applied) {
        this.applied = n
        // The regular control handler validates the event and checks control rights.
        this.apply({ type: 'input', event })
      }
      if (n <= this.applied) this.held.delete(n)
    }
  }
}

type Cursor = Extract<RemoteDesktopHostToViewerControl, { type: 'cursor.state' }> & {
  image?: string
  n?: number
}

export class CursorCopies extends Copies {
  take(state: Cursor): Cursor {
    if (this.n === undefined) return state
    const numbered = { ...state, n: ++this.n }
    if (this.open) this.repeat(encode(numbered))
    return numbered
  }
}

export class CursorGate {
  private latest = 0
  private images = new Set<string>()

  image(id: string): void {
    this.images.add(id)
    if (this.images.size > 64) this.images.delete(this.images.values().next().value!)
  }

  reliable({ n }: Cursor): boolean {
    if (n === undefined) return this.latest === 0
    if (!positive(n) || n <= this.latest) return false
    this.latest = n
    return true
  }

  copy(data: Uint8Array): Cursor | null {
    const state = decode(data) as Cursor | undefined
    if (
      state?.type !== 'cursor.state' ||
      !positive(state.n) ||
      !Number.isFinite(state.x) ||
      !Number.isFinite(state.y) ||
      typeof state.visible !== 'boolean' ||
      !isRemoteDesktopCursorShape(state.shape) ||
      (state.image !== undefined && !this.images.has(state.image))
    )
      return null
    return this.reliable(state) ? state : null
  }
}
