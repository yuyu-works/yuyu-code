import {
  encodeRemoteDesktopControlMessage,
  type RemoteDesktopInputEvent,
  type RemoteDesktopViewerToHostControl,
} from './remote-desktop'

type Write = () => Promise<unknown> | void

/** Only one move waits behind a slow write. Other input is a boundary in the ordered stream. */
export class MoveWriter {
  private writing?: Promise<unknown>
  private pending?: Write

  move(write: Write): void {
    if (this.writing) {
      this.pending = write
      return
    }
    const writing = write()
    if (!writing) return
    this.writing = writing
    const done = (): void => {
      if (this.writing === writing) {
        this.writing = undefined
        this.flush()
      }
    }
    void writing.then(done, done)
  }

  flush(): void {
    const pending = this.pending
    if (!pending) return
    this.clear()
    this.move(pending)
  }

  clear(): void {
    this.pending = undefined
    this.writing = undefined
  }

  control(
    stream: { write(bytes: Uint8Array): Promise<void> },
    message: RemoteDesktopViewerToHostControl,
  ): void {
    const write = (): Promise<void> | void => {
      try {
        return stream.write(encodeRemoteDesktopControlMessage(message)).catch(() => {})
      } catch {
        // Ignore malformed outbound frames.
      }
    }
    if (message.type === 'input' && message.event.kind === 'mouseMove') return this.move(write)
    if (message.type !== 'video.ack' && (message.type !== 'session.ping' || message.id < 0))
      this.flush()
    void write()
  }
}

const MOVE_INTERVAL = 16

/** Send the first sample immediately, then the latest position at each deadline. */
export class PointerMoves {
  private last = -Infinity
  private pending?: Write
  private timer?: ReturnType<typeof setTimeout>
  private readonly writer = new MoveWriter()

  constructor(private readonly now: () => number) {}

  move(write: Write): void {
    this.pending = write
    const wait = MOVE_INTERVAL - (this.now() - this.last)
    if (wait <= 0) this.send()
    else if (this.timer === undefined) this.timer = setTimeout(() => this.send(), Math.ceil(wait))
  }

  private send(): void {
    const pending = this.pending
    this.cancelTimer()
    if (!pending) return
    this.last = this.now()
    this.writer.move(pending)
  }

  flush(): void {
    this.send()
    this.writer.flush()
  }

  clear(): void {
    this.cancelTimer()
    this.writer.clear()
    this.last = -Infinity
  }

  private cancelTimer(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = undefined
  }
}

export function roundedPosition(event: RemoteDesktopInputEvent): RemoteDesktopInputEvent {
  if (event.kind !== 'mouseMove' && event.kind !== 'mouseButton' && event.kind !== 'wheel')
    return event
  return {
    ...event,
    ...(event.x !== undefined ? { x: Math.round(event.x * 100000) / 100000 } : {}),
    ...(event.y !== undefined ? { y: Math.round(event.y * 100000) / 100000 } : {}),
  }
}
