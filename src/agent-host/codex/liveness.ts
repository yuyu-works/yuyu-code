import { setImmediate as nextTurn } from 'node:timers/promises'
import type { GetAccountResponse } from './protocol'
import { RpcError, type RpcPeer } from './rpc'
import { METHOD_NOT_FOUND } from './thread-lifecycle'

type Timers = Set<ReturnType<typeof setTimeout>>

const HOST_DELAY_MS = 1_000

/** Give Node a chance to read replies already in the pipe before aborting a probe. */
export function stallTimer(
  timers: Timers,
  ms: number,
  kind: 'warning' | 'probe',
  fire: () => void,
) {
  const due = performance.now() + ms
  const check = async () => {
    // From a timer the next check phase follows poll. After a host pause, allow
    // a full extra turn to drain queued input, even for the initial warning.
    if (kind === 'probe' || performance.now() - due >= HOST_DELAY_MS) {
      await nextTurn()
      if (performance.now() - due >= HOST_DELAY_MS) await nextTurn()
    }
    if (timers.delete(timer)) fire()
  }
  const timer = setTimeout(() => void check(), ms)
  timer.unref?.()
  timers.add(timer)
  return timer
}

/** Keep the original sign-in answer eligible while the local probe is in flight. */
export async function readSignIn(
  rpc: RpcPeer,
  timers: Timers,
  warningMs: number,
  probe: () => Promise<boolean>,
): Promise<GetAccountResponse | 'alive' | 'unresponsive'> {
  const abort = new AbortController()
  const warning = Promise.withResolvers<boolean>()
  const timer = stallTimer(timers, warningMs, 'warning', () => warning.resolve(probe()))
  try {
    const reading = rpc.request<GetAccountResponse>(
      'account/read',
      { refreshToken: false },
      undefined,
      abort.signal,
      'activity',
    )
    const result = await Promise.race([reading, warning.promise])
    if (typeof result !== 'boolean') return result
    return result ? 'alive' : 'unresponsive'
  } finally {
    clearTimeout(timer)
    timers.delete(timer)
    abort.abort()
  }
}

/** Each part of /status gets its own deadline. A cancelled command skips the remaining parts. */
export function statusRead<T>(
  command: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T | null> {
  if (command.aborted) return Promise.resolve(null)
  // A local account lookup can outlive the RPC connection and its stall timers.
  return withRpcTimeout(null, 10_000, async (deadline) => {
    const signal = AbortSignal.any([command, deadline])
    // Account metadata may still be loading from disk after its RPC has returned.
    const stopped = Promise.withResolvers<null>()
    const cancel = () => stopped.resolve(null)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await Promise.race([read(signal), stopped.promise])
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  })
}

/** Give up only this request. RpcPeer drops its pending entry and ignores a late reply. */
async function withRpcTimeout<T>(
  probeTimers: Timers | null,
  timeoutMs: number,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T | null> {
  const abort = new AbortController()
  const timer = probeTimers
    ? stallTimer(probeTimers, timeoutMs, 'probe', () => abort.abort())
    : setTimeout(() => abort.abort(), timeoutMs).unref()
  try {
    return await request(abort.signal)
  } catch (error) {
    if (abort.signal.aborted) return null
    throw error
  } finally {
    clearTimeout(timer)
    probeTimers?.delete(timer)
  }
}

/** Account reads can wait for workspace routing over HTTPS. Only older servers need that probe. */
export async function probeAppServer(
  rpc: RpcPeer,
  timers: Timers,
  timeoutMs: number,
): Promise<boolean> {
  const ms = Math.max(1, timeoutMs)
  for (;;) {
    let received = rpc.receivedCount
    const due = performance.now() + ms
    const answered = await withRpcTimeout(timers, ms, async (signal) => {
      try {
        await rpc.request('config/read', { includeLayers: false }, undefined, signal)
      } catch (error) {
        if (!(error instanceof RpcError && error.code === METHOD_NOT_FOUND)) throw error
        // A reply first read at the deadline proves activity. No time remains for a fallback.
        if (performance.now() >= due) return true
        // Discount only this error. Another thread may already have answered during the probe.
        received++
        await rpc.request('account/read', { refreshToken: false }, undefined, signal)
      }
      return true
    }).catch(() => true)
    // A busy server can keep serving other threads while the probe waits in its queue.
    if (answered !== null || rpc.receivedCount !== received || rpc.isClosed) return true
    // A host pause says nothing about the server. Give a fresh probe its full window.
    if (performance.now() - due < HOST_DELAY_MS) return false
  }
}
