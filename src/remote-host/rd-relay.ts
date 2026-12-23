// This path never participates in ordinary relay discovery or connection pooling.
import {
  connectMessage,
  isJoined,
  isRelayHostId,
  parseRelayInfo,
  parseRelayToHost,
  PING,
  PONG,
  rdNodeToken,
  relaySocketUrl,
  signInMessage,
  type RelayKey,
} from '@shared/remote/relay'
import {
  RD_RELAY_FEATURE,
  type RdRelayBinding,
  type RdRelayGrant,
  type RdRelayReason,
} from '@shared/remote/rd-relay'
import type { Transport } from '@shared/remote/transport'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import { openRelaySocket, readRelayInfo } from './relay-net'

export interface RdCatalog {
  rdGrant(regionId?: string, rejected?: string): Promise<RdRelayGrant | null>
  rdCurrent(regionId: string): RdRelayGrant | null
}

export class RdRelayFailure extends Error {
  constructor(readonly reason: RdRelayReason) {
    super('Remote Desktop relay: ' + reason)
  }
}

function refusal(code: number): RdRelayReason {
  switch (code) {
    case 4430:
      return 'busy'
    case 4431:
      return 'account-limit'
    case 4401:
    case 4403:
      return 'forbidden'
    default:
      return 'failed'
  }
}

function valid(grant: RdRelayGrant): boolean {
  const claims = rdNodeToken(grant, grant.id, grant.generation, Date.now())
  return (
    !!claims &&
    claims.account === grant.account &&
    claims.family === grant.family &&
    !!grant.pin &&
    grant.url.startsWith('https://') &&
    URL.parse(grant.url)?.origin === grant.url
  )
}

function matches(previous: RdRelayGrant, next: RdRelayGrant | null): next is RdRelayGrant {
  return (
    !!next &&
    previous.id === next.id &&
    previous.generation === next.generation &&
    previous.url === next.url &&
    previous.pin === next.pin &&
    previous.maxStreams === next.maxStreams &&
    previous.family === next.family &&
    previous.account === next.account &&
    valid(next)
  )
}

interface HostRegistration {
  id: string
  key: RelayKey
  accept(transport: Transport, grant: RdRelayGrant): void
  /** `code` is the node's when it closed the registration. */
  lost(reason: RdRelayReason, code?: number): void
}

interface Registration {
  users: Set<AbortSignal>
  abort: AbortController
  grant: RdRelayGrant
  ready: Promise<void>
}

interface Connection {
  host?: HostRegistration
  id: string
  grant: RdRelayGrant
  signal: AbortSignal
  lost(reason: RdRelayReason, code?: number): void
}

const HANDSHAKE_MS = 15_000
const ACCEPT_HEADROOM = 2

/** A registration is shared only by viewers of this host on the same node. */
export class RdRelay {
  private readonly registrations = new Map<string, Registration>()
  private readonly watchers = new Set<() => void>()

  constructor(readonly catalog: RdCatalog) {}

  changed(): void {
    for (const check of [...this.watchers]) check()
  }

  watch(grant: RdRelayGrant, cancel: () => void, signal: AbortSignal): void {
    const check = (): void => {
      if (!matches(grant, this.catalog.rdCurrent(grant.id))) cancel()
    }
    if (signal.aborted) return
    this.watchers.add(check)
    signal.addEventListener('abort', () => this.watchers.delete(check), { once: true })
    check()
  }

  async prepare(
    host: HostRegistration,
    binding: RdRelayBinding,
    signal: AbortSignal,
  ): Promise<RdRelayReason | null> {
    try {
      const grant = await this.catalog.rdGrant(binding.regionId)
      if (
        !grant ||
        grant.id !== binding.regionId ||
        grant.generation !== binding.generation ||
        !matches(grant, this.catalog.rdCurrent(grant.id)) ||
        signal.aborted
      )
        return 'unavailable'
      let registration = this.registrations.get(grant.id)
      if (registration && !matches(registration.grant, grant)) return 'unavailable'
      if (!registration) {
        const abort = new AbortController()
        const ready = this.open({
          id: host.id,
          host,
          grant,
          signal: abort.signal,
          lost: (reason, code) => {
            if (this.registrations.get(grant.id)?.abort !== abort) return
            this.registrations.delete(grant.id)
            abort.abort()
            host.lost(reason, code)
          },
        }).then(() => {})
        registration = { grant, abort, users: new Set(), ready }
        this.registrations.set(grant.id, registration)
      }
      const release = (): void => {
        registration.users.delete(signal)
        if (!registration.users.size) {
          if (this.registrations.get(grant.id) === registration) this.registrations.delete(grant.id)
          registration.abort.abort()
        }
      }
      registration.users.add(signal)
      signal.addEventListener('abort', release, { once: true })
      try {
        await registration.ready
        return signal.aborted || registration.abort.signal.aborted ? 'failed' : null
      } catch (error) {
        release()
        throw error
      }
    } catch (error) {
      return error instanceof RdRelayFailure ? error.reason : 'failed'
    }
  }

  async connect(
    id: string,
    grant: RdRelayGrant,
    signal: AbortSignal,
    lost: Connection['lost'],
  ): Promise<Transport> {
    // The notice and host preparation can outlive the catalog used to offer this route.
    signal.throwIfAborted()
    const current = await this.catalog.rdGrant(grant.id)
    if (!valid(grant) || !matches(grant, current)) throw new RdRelayFailure('unavailable')
    const socket = await this.open({ id, grant: current, signal, lost })
    return webSocketTransport(socket, true)
  }

  private async open(options: Connection): Promise<WebSocket> {
    const { id, signal } = options
    if (!isRelayHostId(id)) throw new RdRelayFailure('unavailable')
    let grant = options.grant
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      if (!valid(grant)) throw new RdRelayFailure('unavailable')
      const info = parseRelayInfo(await readRelayInfo(grant.url + '/v1', grant.pin))
      if (!info?.features.includes(RD_RELAY_FEATURE)) throw new RdRelayFailure('failed')
      signal.throwIfAborted()
      const fresh = this.catalog.rdCurrent(grant.id)
      if (!matches(grant, fresh)) throw new RdRelayFailure('unavailable')
      try {
        return await this.authenticate({ ...options, grant: fresh })
      } catch (error) {
        if (
          attempt ||
          signal.aborted ||
          !(error instanceof RdRelayFailure) ||
          error.reason !== 'forbidden'
        )
          throw error
        const renewed = await this.catalog.rdGrant(fresh.id, fresh.token)
        if (!matches(fresh, renewed) || renewed.token === fresh.token) throw error
        grant = renewed
      }
    }
  }

  private authenticate({ id, grant, host, signal, lost }: Connection): Promise<WebSocket> {
    const path = '/v1/rd/hosts/' + id
    const socket = openRelaySocket(
      relaySocketUrl(grant.url, host ? path : path + '/connect'),
      grant.pin,
    )
    return new Promise((resolve, reject) => {
      let signed = false
      let ready = false
      let settled = false
      let stopped = false
      let expires: ReturnType<typeof setTimeout>
      let ping: ReturnType<typeof setInterval> | undefined
      const accepted = new Set<WebSocket>()
      const timeout = setTimeout(() => stop(), HANDSHAKE_MS)
      const stop = (reason: RdRelayReason = 'failed', code?: number): void => {
        if (stopped) return
        stopped = true
        clearTimeout(timeout)
        clearTimeout(expires)
        clearInterval(ping)
        signal.removeEventListener('abort', cancel)
        this.watchers.delete(check)
        socket.close()
        for (const device of accepted) device.close()
        if (!settled) reject(new RdRelayFailure(reason))
        else if (!signal.aborted) lost(reason, code)
      }
      const cancel = (): void => stop()
      const check = (): void => {
        if (stopped) return
        const current = this.catalog.rdCurrent(grant.id)
        if (grant.expiresAt <= Date.now() || !matches(grant, current)) return stop('unavailable')
        if (ready && grant.token !== current.token) {
          if (socket.readyState !== socket.OPEN) return stop()
          socket.send(JSON.stringify({ type: 'token', token: current.token }))
          grant = current
        }
        clearTimeout(expires)
        expires = setTimeout(() => stop('unavailable'), Math.max(0, grant.expiresAt - Date.now()))
      }
      const joined = (): void => {
        if (!signed || ready) return stop()
        clearTimeout(timeout)
        ready = true
        check()
        if (stopped) return
        if (host) {
          let answered = true
          ping = setInterval(() => {
            if (!answered || socket.readyState !== socket.OPEN) return stop()
            answered = false
            socket.send(PING)
          }, 20_000)
          socket.addEventListener('message', ({ data }) => {
            if (data === PONG) answered = true
          })
        }
        settled = true
        resolve(socket)
      }
      const accept = (token: string): void => {
        if (!host || !ready || !matches(grant, this.catalog.rdCurrent(grant.id))) return stop()
        // Count sockets from creation through close, including handshakes and teardown.
        if (accepted.size >= grant.maxStreams + ACCEPT_HEADROOM) return
        const device = openRelaySocket(
          relaySocketUrl(grant.url, path + '/accept/' + token),
          grant.pin,
        )
        accepted.add(device)
        device.addEventListener('close', () => accepted.delete(device))
        void webSocketTransport(device, true).then(
          (transport) => {
            if (stopped || !matches(grant, this.catalog.rdCurrent(grant.id))) transport.close()
            else host.accept(transport, grant)
          },
          () => device.close(),
        )
      }
      socket.addEventListener('close', (event) => stop(refusal(event.code), event.code))
      socket.addEventListener('open', () => {
        if (host || stopped) return
        if (!matches(grant, this.catalog.rdCurrent(grant.id)) || !valid(grant))
          return stop('unavailable')
        signed = true
        socket.send(JSON.stringify(connectMessage(grant.token)))
      })
      let challenged = false
      socket.addEventListener('message', ({ data }) => {
        if (stopped) return
        if (!host) {
          if (!ready) {
            if (isJoined(data)) joined()
            else stop()
          }
          return
        }
        if (data === PONG && ready) return
        const msg = parseRelayToHost(data)
        if (msg?.type === 'challenge' && !challenged) {
          challenged = true
          void signInMessage(host.key, grant.url, id, msg.nonce, grant.token)
            .then((message) => {
              if (stopped || socket.readyState !== socket.OPEN) return
              if (!matches(grant, this.catalog.rdCurrent(grant.id)) || !valid(grant))
                return stop('unavailable')
              signed = true
              socket.send(JSON.stringify(message))
            })
            .catch(() => stop())
        } else if (msg?.type === 'ready') joined()
        else if (msg?.type === 'incoming') accept(msg.token)
        else stop()
      })
      signal.addEventListener('abort', cancel, { once: true })
      this.watchers.add(check)
      check()
    })
  }
}
