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
import { udpRegistration, type RegisterUdp } from './rd-relay-udp'
import { openRelaySocket, readRelayInfo } from './relay-net'

export interface RdCatalog {
  suspended?(): boolean
  rdGrant(regionId?: string, rejected?: string): Promise<RdRelayGrant | null>
  rdCurrent(regionId: string): RdRelayGrant | null
  rdAvailable?(): RdRelayGrant | null
}

export class RdRelayFailure extends Error {
  /** `code` is the node's when it closed the connection. */
  constructor(
    readonly reason: RdRelayReason,
    readonly code?: number,
  ) {
    super('Remote Desktop relay: ' + reason)
  }

  /** Whether a line broke, which another try may mend, rather than somebody refusing. */
  get lineBroke(): boolean {
    return this.reason === 'failed' && this.code !== TOO_MANY
  }
}

// An absent session or grant can arrive while the other routes are still trying.
// A refusal, including a declined consent prompt, never carries this hint.
export class RdRelayPending extends RdRelayFailure {
  constructor(readonly whenRenewed?: (ready: () => void, signal: AbortSignal) => void) {
    super('unavailable')
  }
}

/** The node's limit for a minute, towards which another try would count too. */
const TOO_MANY = 4429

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

/**
 * Whether the node closed a viewer's connection because the host's is gone, by itself or with its
 * line. The code is that of whichever of the host's two connections went first.
 */
export function isHostGone(code: number | undefined): boolean {
  return code === 1000 || code === 4404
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
  accept(transport: Transport, grant: RdRelayGrant, register?: RegisterUdp): void
  /** `code` is the node's when it closed the registration. */
  lost(reason: RdRelayReason, code?: number): void
}

interface Registration {
  users: Set<AbortSignal>
  abort: AbortController
  grant: RdRelayGrant
  ready: Promise<void>
  checks: number
  applied: number
  udp: boolean
}

interface Connection {
  host?: HostRegistration
  id: string
  grant: RdRelayGrant
  signal: AbortSignal
  /** Fulfilled once the login may go to the node. */
  cleared: Promise<boolean>
  lost(reason: RdRelayReason, code?: number): void
}

const HANDSHAKE_MS = 15_000
/** For how long a picked node is still thought to be the best. */
const PICK_HOLDS_MS = 10 * 60_000
const ACCEPT_HEADROOM = 2

/** A registration is shared only by viewers of this host on the same node. */
export class RdRelay {
  private readonly registrations = new Map<string, Registration>()
  private readonly watchers = new Set<() => void>()
  /** The node a viewer here was given last. */
  private picked: { id: string; at: number } | null = null

  constructor(
    readonly catalog: RdCatalog,
    private readonly now: () => number = () => performance.now(),
  ) {}

  changed(): void {
    for (const check of [...this.watchers]) check()
  }

  get lastNode(): string | undefined {
    return this.picked?.id
  }

  /** Listen only for usable credentials, without requesting a refresh on every catalog event. */
  pending(previous: RdRelayGrant | null, last?: string): RdRelayPending {
    const current = (): RdRelayGrant | null => {
      if (previous) return this.catalog.rdCurrent(previous.id)
      if (this.catalog.rdAvailable) return this.catalog.rdAvailable()
      return last ? this.catalog.rdCurrent(last) : null
    }
    const token = previous?.token ?? current()?.token
    return new RdRelayPending((ready, signal) => {
      if (signal.aborted) return
      const check = (): void => {
        const next = current()
        if (!next || next.token === token) return
        if (previous ? !matches(previous, next) : !valid(next)) return
        this.watchers.delete(check)
        ready()
      }
      this.watchers.add(check)
      signal.addEventListener('abort', () => this.watchers.delete(check), { once: true })
      check()
    })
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

  /**
   * The node for a picture: the one that it had when it comes back, or one picked lately, about
   * which `connect` asks main while the host gets ready. Or else the best by main's list now.
   */
  async pick(comesBack: boolean): Promise<RdRelayGrant | null> {
    const { picked } = this
    if (picked && (comesBack || this.now() - picked.at < PICK_HOLDS_MS)) {
      const had = this.catalog.rdCurrent(picked.id)
      if (had && valid(had)) return had
    }
    const grant = await this.catalog.rdGrant()
    this.picked = grant && { id: grant.id, at: this.now() }
    return grant
  }

  /** The viewer can get its renewed grant just before the host does. Keep the same request
   * briefly, without dialing or asking for another refresh while the grant is missing. */
  private waitForGrant(binding: RdRelayBinding, signal: AbortSignal): Promise<RdRelayGrant | null> {
    if (signal.aborted) return Promise.resolve(null)
    return new Promise((resolve) => {
      const done = (grant: RdRelayGrant | null): void => {
        clearTimeout(timer)
        this.watchers.delete(check)
        signal.removeEventListener('abort', cancel)
        resolve(grant)
      }
      const cancel = (): void => done(null)
      const check = (): void => {
        const grant = this.catalog.rdCurrent(binding.regionId)
        if (grant && grant.generation === binding.generation && valid(grant)) done(grant)
      }
      const timer = setTimeout(cancel, 500)
      signal.addEventListener('abort', cancel, { once: true })
      this.watchers.add(check)
      check()
    })
  }

  async prepare(
    host: HostRegistration,
    binding: RdRelayBinding,
    signal: AbortSignal,
  ): Promise<RdRelayReason | null> {
    const asked = (grant: RdRelayGrant | null): grant is RdRelayGrant =>
      grant?.id === binding.regionId && grant.generation === binding.generation
    try {
      // The list as last read is enough to set out with. Main is asked meanwhile.
      const held = this.catalog.rdCurrent(binding.regionId)
      const known = asked(held) && valid(held)
      const listed = known ? null : await this.catalog.rdGrant(binding.regionId)
      let grant = known ? held : listed
      if (!held && !grant) grant = await this.waitForGrant(binding, signal)
      if (!asked(grant) || !matches(grant, this.catalog.rdCurrent(grant.id)) || signal.aborted)
        return 'unavailable'
      let registration = this.registrations.get(grant.id)
      if (registration && !matches(registration.grant, grant)) return 'unavailable'
      const cleared = this.clear(grant, !listed)
      if (!registration) {
        const abort = new AbortController()
        const ready = this.open({
          id: host.id,
          host,
          grant,
          signal: abort.signal,
          cleared,
          lost: (reason, code) => {
            if (this.registrations.get(grant.id)?.abort !== abort) return
            this.registrations.delete(grant.id)
            abort.abort()
            host.lost(reason, code)
          },
        }).then(() => {})
        registration = { grant, abort, users: new Set(), ready, checks: 0, applied: 0, udp: false }
        this.registrations.set(grant.id, registration)
      }
      const check = ++registration.checks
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
        const [, udp] = await Promise.all([registration.ready, cleared])
        // Only a newer successful check can supersede this viewer's result.
        if (check > registration.applied) {
          registration.applied = check
          registration.udp = udp
        }
        return signal.aborted || registration.abort.signal.aborted ? 'failed' : null
      } catch (error) {
        release()
        throw error
      }
    } catch (error) {
      return error instanceof RdRelayFailure ? error.reason : 'failed'
    }
  }

  /** Meets the host at the node, once it is `there`. What else that takes is done meanwhile. */
  async connect(
    id: string,
    grant: RdRelayGrant,
    signal: AbortSignal,
    lost: Connection['lost'],
    there: Promise<void>,
  ): Promise<Transport> {
    // The notice can outlive the catalog used to offer this route.
    signal.throwIfAborted()
    if (!matches(grant, this.catalog.rdCurrent(grant.id))) throw new RdRelayFailure('unavailable')
    const cleared = this.clear(grant, true)
    await Promise.all([there, cleared])
    const socket = await this.open({ id, grant, signal, cleared, lost })
    return webSocketTransport(socket, true)
  }

  /**
   * What a login waits for: main lists the node as before when it is asked `again`, and the node
   * says that it carries desktops, which leaves a connection open there for the next socket.
   */
  private clear(grant: RdRelayGrant, again: boolean): Promise<boolean> {
    const listed = again ? this.catalog.rdGrant(grant.id) : Promise.resolve(grant)
    const cleared = Promise.all([
      listed.then((now) => {
        if (!matches(grant, now)) throw new RdRelayFailure('unavailable')
      }),
      readRelayInfo(grant.url + '/v1', grant.pin).then((info) => {
        const features = parseRelayInfo(info)?.features
        if (!features?.includes(RD_RELAY_FEATURE)) throw new RdRelayFailure('failed')
        return features.includes('rd-udp-v1')
      }),
    ]).then(([, udp]) => udp)
    // Whoever waits for it may have given up by then.
    cleared.catch(() => {})
    return cleared
  }

  private async open(options: Connection): Promise<WebSocket> {
    const { id, signal } = options
    if (!isRelayHostId(id)) throw new RdRelayFailure('unavailable')
    let { grant } = options
    let cleared = false
    void options.cleared.then(
      () => (cleared = true),
      () => {},
    )
    for (let refused = false; ;) {
      signal.throwIfAborted()
      const fresh = this.catalog.rdCurrent(grant.id)
      if (!matches(grant, fresh)) throw new RdRelayFailure('unavailable')
      try {
        return await this.authenticate({ ...options, grant: fresh })
      } catch (error) {
        if (!cleared && !signal.aborted) {
          // The node waits 10 seconds for a login, and main may take longer to answer.
          await options.cleared
          continue
        }
        if (
          refused ||
          signal.aborted ||
          !(error instanceof RdRelayFailure) ||
          error.reason !== 'forbidden'
        )
          throw error
        refused = true
        const renewed = await this.catalog.rdGrant(fresh.id, fresh.token)
        if (!matches(fresh, renewed) || renewed.token === fresh.token) throw error
        grant = renewed
      }
    }
  }

  private authenticate(options: Connection): Promise<WebSocket> {
    const { id, host, signal, cleared, lost } = options
    let { grant } = options
    const path = '/v1/rd/hosts/' + id
    const socket = openRelaySocket(
      relaySocketUrl(grant.url, host ? path : path + '/connect'),
      grant.pin,
      true,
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
        if (!settled) reject(new RdRelayFailure(reason, code))
        else if (!signal.aborted) lost(reason, code)
      }
      const cancel = (): void => stop()
      const check = (): void => {
        if (stopped) return
        const current = this.catalog.rdCurrent(grant.id)
        if (grant.expiresAt <= Date.now() || !matches(grant, current)) return stop('unavailable')
        if (ready && !this.catalog.suspended?.() && grant.token !== current.token) {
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
      const supportsUdp = (): boolean => {
        const registration = this.registrations.get(grant.id)
        return registration?.abort.signal === signal && registration.udp
      }
      const accept = (token: string): void => {
        if (!host || !ready || !matches(grant, this.catalog.rdCurrent(grant.id))) return stop()
        // Count sockets from creation through close, including handshakes and teardown.
        if (accepted.size >= grant.maxStreams + ACCEPT_HEADROOM) return
        const device = openRelaySocket(
          relaySocketUrl(grant.url, path + '/accept/' + token),
          grant.pin,
          true,
        )
        accepted.add(device)
        device.addEventListener('close', () => accepted.delete(device))
        void webSocketTransport(device, true).then(
          (transport) => {
            if (stopped || !matches(grant, this.catalog.rdCurrent(grant.id))) transport.close()
            else
              host.accept(
                transport,
                grant,
                supportsUdp() ? udpRegistration(device, grant.url, supportsUdp) : undefined,
              )
          },
          () => device.close(),
        )
      }
      socket.addEventListener('close', (event) => stop(refusal(event.code), event.code))
      socket.addEventListener('open', () => {
        if (host || stopped) return
        const current = this.catalog.rdCurrent(grant.id)
        if (this.catalog.suspended?.() || !matches(grant, current) || !valid(grant))
          return stop('unavailable')
        grant = current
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
          void cleared
            .then(() => signInMessage(host.key, grant.url, id, msg.nonce, grant.token))
            .then((message) => {
              if (stopped || socket.readyState !== socket.OPEN) return
              const current = this.catalog.rdCurrent(grant.id)
              if (this.catalog.suspended?.() || !matches(grant, current) || !valid(grant))
                return stop('unavailable')
              grant = current
              signed = true
              socket.send(JSON.stringify({ ...message, token: current.token }))
            })
            .catch((error) => stop(error instanceof RdRelayFailure ? error.reason : 'failed'))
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
