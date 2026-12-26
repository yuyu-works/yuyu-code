import { isIP } from 'node:net'

export interface IceCredentials {
  ufrag: string
  pwd: string
}

type Endpoint = { address: string; port: number }

export type RegisterUdp = (
  host: IceCredentials,
  device: IceCredentials,
  signal: AbortSignal,
) => Promise<Endpoint | null>

/** Only the pinned accept socket owns this pair. Its text replies are ordered but have no ids. */
export function udpRegistration(
  socket: WebSocket,
  url: string,
  enabled: () => boolean,
): RegisterUdp | undefined {
  const address = new URL(url).hostname.replace(/^\[|\]$/g, '')
  if (!isIP(address)) return
  let sent = 0
  let received = 0
  let current: { finish(endpoint: Endpoint | null): void; forget(): void } | undefined

  const send = (message: unknown): boolean => {
    if (!enabled() || socket.readyState !== socket.OPEN) return false
    try {
      socket.send(JSON.stringify(message))
      sent++
      return true
    } catch {
      return false
    }
  }
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string' || received === sent) return
    try {
      const reply = JSON.parse(data)
      // Count withdrawals and expired requests too, without retaining their callbacks.
      if (reply?.type !== 'udp' || ++received !== sent) return
      const port = reply.port
      if (Number.isInteger(port) && port > 0 && port <= 65535) current?.finish({ address, port })
      else current?.forget()
    } catch {
      // Other text belongs to the relay.
    }
  })
  socket.addEventListener('close', () => current?.forget())

  return (host, device, signal) => {
    if (signal.aborted || !send({ type: 'udp', host, device })) return Promise.resolve(null)
    current?.forget()
    return new Promise((resolve) => {
      const finish = (endpoint: Endpoint | null): void => {
        clearTimeout(timeout)
        resolve(endpoint)
      }
      const forget = (): void => {
        signal.removeEventListener('abort', withdraw)
        current = undefined
        finish(null)
      }
      const withdraw = (): void => {
        forget()
        send({ type: 'udp' })
      }
      const timeout = setTimeout(withdraw, 5000)
      current = { finish, forget }
      signal.addEventListener('abort', withdraw, { once: true })
    })
  }
}
