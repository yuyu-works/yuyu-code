// Test helper: a connection as slow, as far away and as unreliable as a test needs.

import type { Transport } from '@shared/remote/transport'

export interface Shape {
  /** How long each message is on its way. */
  delayMs?: number
  bytesPerSec?: number
  /** The share of messages that are lost and sent again, as TCP does, after `resendMs`. */
  loss?: number
  resendMs?: number
}

export interface ShapedLink {
  /** Nothing gets through from now on, and neither end is told. */
  stall(): void
  /** What waited goes through, then the rest. */
  recover(): void
}

/** Puts what `transport` sends through `shape`; `link` is shared by both ends of a connection. */
export function shaped(
  transport: Transport,
  shape: Shape,
  link: ShapedLinkState = new ShapedLinkState(),
): Transport {
  const queue: { data: Uint8Array; at: number }[] = []
  let waiting = 0
  let freeAt = 0
  const drains: (() => void)[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  const pump = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    while (!link.stalled && queue[0] && queue[0].at <= Date.now()) {
      const { data } = queue.shift()!
      waiting -= data.length
      transport.send(data)
    }
    if (waiting === 0) for (const resolve of drains.splice(0)) resolve()
    if (!link.stalled && queue[0]) timer = setTimeout(pump, Math.max(1, queue[0].at - Date.now()))
  }
  link.pumps.add(pump)
  return {
    ...transport,
    send: (data) => {
      const takes = shape.bytesPerSec ? (data.length * 1000) / shape.bytesPerSec : 0
      const lost = shape.loss !== undefined && link.random() < shape.loss
      freeAt = Math.max(freeAt, Date.now()) + takes + (lost ? (shape.resendMs ?? 200) : 0)
      queue.push({ data: data.slice(), at: freeAt + (shape.delayMs ?? 0) })
      waiting += data.length
      pump()
    },
    buffered: () => waiting + transport.buffered(),
    drained: () =>
      waiting === 0 ? transport.drained() : new Promise((resolve) => drains.push(resolve)),
    close: () => {
      link.pumps.delete(pump)
      if (timer) clearTimeout(timer)
      for (const resolve of drains.splice(0)) resolve()
      transport.close()
    },
  }
}

export class ShapedLinkState implements ShapedLink {
  stalled = false
  readonly pumps = new Set<() => void>()
  private seed = 1

  stall(): void {
    this.stalled = true
  }

  recover(): void {
    this.stalled = false
    for (const pump of this.pumps) pump()
  }

  /** The same sequence every run. */
  random(): number {
    this.seed = (this.seed * 48271) % 2147483647
    return this.seed / 2147483647
  }
}
