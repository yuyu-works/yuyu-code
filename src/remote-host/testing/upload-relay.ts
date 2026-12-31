export const HOP_MS = 15
export type Pass = (bytes: number, arrive: () => void) => void

/** One speed for all, first come, first served; of each socket one message at a time waits for it. */
export class Relay {
  readonly bytesPerMs: number
  private freeAt = -Infinity

  constructor(mbps: number) {
    this.bytesPerMs = (mbps * 1e6) / 8 / 1000 / 1.05
  }

  socket(): Pass {
    const queue: { bytes: number; arrive: () => void }[] = []
    let busy = false
    const next = (): void => {
      const message = queue.shift()
      busy = message !== undefined
      if (!message) return
      const now = performance.now()
      this.freeAt = Math.max(this.freeAt, now - 250) + message.bytes / this.bytesPerMs
      setTimeout(
        () => {
          message.arrive()
          next()
        },
        Math.max(0, Math.ceil(this.freeAt - now)),
      )
    }
    return (bytes, arrive) => {
      queue.push({ bytes, arrive })
      if (!busy) next()
    }
  }
}

/** In order, `HOP_MS` later. */
function hop(): (arrive: () => void) => void {
  let due = 0
  return (arrive) => {
    const now = performance.now()
    due = Math.max(due, now + HOP_MS)
    setTimeout(arrive, Math.ceil(due - now))
  }
}

/** One direction of a connection through `relay`. */
export function line(relay: Relay): Pass {
  const near = hop()
  const pass = relay.socket()
  const far = hop()
  return (bytes, arrive) => near(() => pass(bytes, () => far(arrive)))
}

/** A frame that holds `bytes`: padded to 256, 512 and so on, and sealed. */
export const frame = (bytes: number): number =>
  Math.min(65_519, 2 ** Math.max(8, Math.ceil(Math.log2(bytes)))) + 16
