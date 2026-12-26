import type { MediaClock, MediaStream } from './line'

export function clock() {
  let time = 0
  const alarms = new Map<() => void, number>()
  const timer: MediaClock = {
    now: () => time,
    random: () => 0.25,
    after(ms, run) {
      const fire = () => run()
      alarms.set(fire, time + ms)
      return () => alarms.delete(fire)
    },
  }
  const advance = (ms: number) => {
    const end = time + ms
    while (alarms.size) {
      let next = Infinity
      let run: (() => void) | undefined
      for (const [callback, at] of alarms) {
        if (at < next) {
          next = at
          run = callback
        }
      }
      if (!run || next > end) break
      alarms.delete(run)
      time = next
      run()
    }
    time = end
  }
  return { timer, advance, alarms }
}

export function signals() {
  function side(): MediaStream & { push(bytes: Uint8Array): void; finish(): void } {
    let data: ((bytes: Uint8Array) => void) | undefined
    let end: (() => void) | undefined
    let close: (() => void) | undefined
    let closed = false
    return {
      get closed() {
        return closed
      },
      onClose(fn) {
        close = fn
        if (closed) fn()
        return () => {
          close = undefined
        }
      },
      onEnd(fn) {
        end = fn
        return () => {
          end = undefined
        }
      },
      onData(fn) {
        data = fn
        return () => {
          data = undefined
        }
      },
      consume() {},
      push(bytes) {
        data?.(bytes)
      },
      finish() {
        end?.()
      },
      async write(bytes) {
        const peer = this === host ? viewer : host
        peer.push(bytes.subarray(0, 3))
        peer.push(bytes.subarray(3))
      },
      async cancel() {
        if (closed) return
        closed = true
        close?.()
        const peer = this === host ? viewer : host
        if (!peer.closed) await peer.cancel()
      },
    }
  }
  const host = side()
  const viewer = side()
  return { host, viewer }
}
