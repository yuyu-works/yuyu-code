import type { GetAccountResponse } from './protocol'
import { RpcError, type RpcPeer } from './rpc'
import { METHOD_NOT_FOUND } from './thread-lifecycle'

type Timers = Set<ReturnType<typeof setTimeout>>

/** Keep the original sign-in answer eligible while the local probe is in flight. */
export async function readSignIn(
  rpc: RpcPeer,
  timers: Timers,
  warningMs: number,
  probe: () => Promise<boolean>,
): Promise<GetAccountResponse | 'alive' | 'unresponsive'> {
  const abort = new AbortController()
  const warning = Promise.withResolvers<boolean>()
  const timer = setTimeout(() => warning.resolve(probe()), warningMs)
  timer.unref?.()
  timers.add(timer)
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
export async function withRpcTimeout<T>(
  timers: Timers | null,
  timeoutMs: number,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T | null> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  timer.unref?.()
  timers?.add(timer)
  try {
    return await request(abort.signal)
  } catch (error) {
    if (abort.signal.aborted) return null
    throw error
  } finally {
    clearTimeout(timer)
    timers?.delete(timer)
  }
}

/** Account reads can wait for workspace routing over HTTPS. Only older servers need that probe. */
export async function probeAppServer(
  rpc: RpcPeer,
  timers: Timers,
  timeoutMs: number,
): Promise<boolean> {
  let received = rpc.receivedCount
  const answered = await withRpcTimeout(timers, Math.max(1, timeoutMs), async (signal) => {
    try {
      await rpc.request('config/read', { includeLayers: false }, undefined, signal)
    } catch (error) {
      if (!(error instanceof RpcError && error.code === METHOD_NOT_FOUND)) throw error
      // Discount only this error. Another thread may already have answered during the probe.
      received++
      await rpc.request('account/read', { refreshToken: false }, undefined, signal)
    }
    return true
  }).catch(() => true)
  // A busy server can keep serving other threads while the probe waits in its queue.
  return answered !== null || rpc.receivedCount !== received
}
