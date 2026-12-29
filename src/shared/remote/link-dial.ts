import { startDeviceChannel, type DeviceChannel } from './device-channel'
import type { KeyPair } from './noise'
import type { Hello } from './protocol'
import type { DataLaneRouteKind } from './relay-pace'
import type { Transport } from './transport'
import { webSocketTransport } from './websocket-transport'

/** How long opening a direct WebSocket or racing a direct route dial + handshake may take. */
export const DIAL_TIMEOUT_MS = 10_000

/** The longest wait between tries. */
const MAX_RETRY_MS = 30_000

/** The path the host takes the channel's WebSocket on. */
export const CHANNEL_PATH = '/channel'

/** The DOMException an aborted fetch rejects with, so callers tell it apart as they do there. */
export function aborted(): DOMException {
  return new DOMException('The request was aborted', 'AbortError')
}

/** The WebSocket address of the channel on this page's own origin. */
export function channelUrl(location: { protocol: string; host: string }): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${CHANNEL_PATH}`
}

/** About 1 s after the first failure, doubling to 30 s, give or take a fifth. */
export function retryDelay(failures: number): number {
  const base = Math.min(MAX_RETRY_MS, 1000 * 2 ** Math.max(0, failures - 1))
  return Math.round(base * (0.8 + Math.random() * 0.4))
}

/** Opens a transport. A lone route can give a slow WebSocket upgrade more time. */
export type Dial = (signal?: AbortSignal, openTimeoutMs?: number) => Promise<Transport>

/** One way to the host: a key that names it for ranking, whether a relay carries it, its dial. */
export interface LinkRoute {
  key: string
  relay: boolean
  routeKind?: DataLaneRouteKind
  /** Optional server-reported load penalty in ms for relay routes. */
  penaltyMs?: number
  dial: Dial
}

export interface DialWebSocketOptions {
  /** Maximum milliseconds to wait for the WebSocket upgrade to open; defaults to DIAL_TIMEOUT_MS. */
  timeoutMs?: number
  /** Custom WebSocket factory for tests; defaults to `new WebSocket(url)`. */
  openSocket?: (url: string) => WebSocket
}

function closeSocket(socket: WebSocket): void {
  try {
    socket.close(1000)
  } catch {
    // Already closing or closed.
  }
}

export function dialWebSocket(
  url: string,
  signal?: AbortSignal,
  options?: DialWebSocketOptions,
): Dial {
  const openSocket = options?.openSocket ?? ((target: string) => new WebSocket(target))
  return (callSignal, openTimeoutMs) => {
    const timeoutMs = options?.timeoutMs ?? openTimeoutMs ?? DIAL_TIMEOUT_MS
    if (signal?.aborted || callSignal?.aborted) return Promise.reject(aborted())
    const socket = openSocket(url)
    return new Promise<Transport>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const cleanup = (): void => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        signal?.removeEventListener('abort', onAbort)
        callSignal?.removeEventListener('abort', onAbort)
      }
      const finishResolve = (transport: Transport): void => {
        if (settled) {
          transport.close()
          return
        }
        settled = true
        cleanup()
        resolve(transport)
      }
      const finishReject = (error: unknown): void => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const onAbort = (): void => {
        closeSocket(socket)
        finishReject(aborted())
      }
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          timer = null
          closeSocket(socket)
          finishReject(new Error('WebSocket dial timed out'))
        }, timeoutMs)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      callSignal?.addEventListener('abort', onAbort, { once: true })
      webSocketTransport(socket).then(finishResolve, finishReject)
    })
  }
}

/** A connection whose handshake is done, waiting for the host's first word. */
export interface Opened {
  channel: DeviceChannel
  transport: Transport
}

/**
 * Starts the device's side of a connection and resolves once the host answered the handshake;
 * the hello goes with it. Pairing passes the code's secret.
 */
export async function openChannel(
  dial: Dial,
  options: {
    hostKey: Uint8Array
    key: KeyPair
    psk?: Uint8Array
    hello: Hello
    signal?: AbortSignal
  },
): Promise<Opened> {
  const { signal, ...channelOptions } = options
  if (signal?.aborted) throw aborted()
  const transport = await dial(signal)
  if (signal?.aborted) {
    transport.close()
    throw aborted()
  }
  const onAbort = (): void => transport.close()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const { opened } = await startDeviceChannel({ transport, ...channelOptions })
    const channel = await opened
    if (signal?.aborted) {
      channel.close()
      throw aborted()
    }
    return { channel, transport }
  } catch (error) {
    transport.close()
    throw signal?.aborted ? aborted() : error
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
