import { RpcError, type RpcPeer } from './rpc'
import { METHOD_NOT_FOUND } from './thread-lifecycle'

type Timers = Set<ReturnType<typeof setTimeout>>

/** Give up only this request. RpcPeer drops its pending entry and ignores a late reply. */
export async function withRpcTimeout<T>(
  timers: Timers,
  timeoutMs: number,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T | null> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  timer.unref?.()
  timers.add(timer)
  try {
    return await request(abort.signal)
  } catch (error) {
    if (abort.signal.aborted) return null
    throw error
  } finally {
    clearTimeout(timer)
    timers.delete(timer)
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
      // The unsupported method reply predates the fallback probe.
      received = rpc.receivedCount
      await rpc.request('account/read', { refreshToken: false }, undefined, signal)
    }
    return true
  }).catch(() => true)
  // A busy server can keep serving other threads while the probe waits in its queue.
  return answered !== null || rpc.receivedCount !== received
}
