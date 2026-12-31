// Relay discovery, attempts and connections all follow the current list of permitted own relays.
// Replacing the list must leave direct connections, cloud relays and other own relays alone.

import { allowsOwnRelay } from '@shared/remote/own-relay'
import { connectSocketPath, relaySocketUrl } from '@shared/remote/relay'
import { dialRelay, relayGuard, type RelayEndpoint } from '@shared/remote/relay-device'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import type { HostClient } from './client'
import { RelayMissed, type RelayRoute } from './dial'

/** An operation stays revoked even if the same origin is permitted again before it settles. */
export interface OwnRelayUse {
  url: string
  revoked: boolean
  close?: () => void
}

export class ClientRelayPaths {
  readonly cloud = new Map<{ close(): void }, string>()
  private origins: string[] | undefined
  private readonly uses = new Set<OwnRelayUse>()

  constructor(
    private readonly host: HostClient,
    private readonly official: (url: string) => boolean,
    private readonly main: (url: string) => boolean,
  ) {}

  allows(url: string): boolean {
    return allowsOwnRelay(this.origins, url)
  }

  setAllowed(origins: string[] | undefined): void {
    this.origins = origins?.slice()
    for (const use of [...this.uses]) {
      if (this.allows(use.url)) continue
      this.uses.delete(use)
      use.revoked = true
      use.close?.()
    }
  }

  watch(url: string): OwnRelayUse {
    const use = { url, revoked: !this.allows(url) }
    if (!use.revoked) this.uses.add(use)
    return use
  }

  release(use: OwnRelayUse): void {
    this.uses.delete(use)
    delete use.close
  }

  via(...args: Parameters<HostClient['relayVia']>): RelayRoute {
    const [id, token, relays, drained, onUnreachable, options] = args
    const client = this.host.options.relay!
    const regions = client.regions
    const account = this.host.account()
    const login = client.peer?.(client.main).login
    const current = () =>
      this.host.account() === account && login === client.peer?.(client.main).login
    const guard = new Map(relays.map((entry) => [entry.url, relayGuard(entry, client.peer)]))
    const tokenFor =
      client.tokenFor &&
      ((url: string) => (current() && guard.get(url)?.() ? client.tokenFor!(url) : null))
    return async (signal) => {
      let joined: { close(): void } | null = null
      let kept: OwnRelayUse | undefined
      // Watch the entire queue, including tiers whose sockets will open later.
      const own = new Map<string, OwnRelayUse>()
      const bySocket = new Map<string, OwnRelayUse>()
      const safeRelays = (): RelayEndpoint[] =>
        relays.flatMap((endpoint): RelayEndpoint[] => {
          // Recheck cloud membership on every retry. Only verified cloud nodes receive a token.
          const supplied = endpoint.token === undefined ? token : endpoint.token
          const { url } = endpoint
          if (own.has(url) || endpoint.own || supplied === null || !this.official(url)) {
            const use = own.get(url) ?? this.watch(url)
            own.set(url, use)
            bySocket.set(relaySocketUrl(url, connectSocketPath(id)), use)
            return use.revoked ? [] : [{ ...endpoint, own: true, token: null }]
          }
          if (regions?.barred?.(url) || !current() || !guard.get(url)?.()) return []
          if (!tokenFor) return [{ ...endpoint, own: false }]
          // A node without its own token cannot use the main relay's.
          const given = tokenFor(url)
          if (given === null) {
            client.nodeRefused?.(endpoint.url)
            return []
          }
          const node = !this.main(endpoint.url)
          const sponsor = this.host.isOrdinarySponsor(endpoint.url)
          return [
            {
              ...endpoint,
              own: false,
              token: given,
              ...(node ? { node } : {}),
              ...(sponsor ? { sponsor } : {}),
            },
          ]
        })
      const dial = () =>
        dialRelay({
          relays: safeRelays(),
          id,
          token,
          tokenFor,
          peer: client.peer,
          openSocket: (url, pin) => {
            const use = bySocket.get(url)
            if (use?.revoked) throw new RelayMissed('relay_not_allowed')
            const socket = client.openSocket(url, pin)
            if (use) {
              use.close = () => {
                try {
                  socket.close(1000)
                } catch {
                  // It may already be closing after another route won.
                }
              }
              if (use.revoked) use.close()
            }
            return socket
          },
          timeoutMs: this.host.timeoutMs,
          ...options,
          signal,
          attempted: (url, outcome) => {
            if (outcome === 'unreachable' && !own.get(url)?.revoked) onUnreachable?.(url)
            if (!own.has(url)) regions?.dialed(url, outcome)
          },
          refused: (url, sent) => {
            if (own.has(url) || !current()) return
            const refused = sent ?? token
            if (!refused) return
            if (tokenFor && !this.main(url)) client.nodeRefused?.(url, refused)
            else client.unauthorized?.(refused)
          },
          drained: (url) => {
            if (!own.has(url)) regions?.drained(url)
            if (drained) drained(url, () => joined?.close())
            else joined?.close()
          },
        })
      try {
        let result = await dial()
        // The cloud policy may also have changed while dialing.
        while (
          result.kind === 'joined' &&
          !own.has(result.relay) &&
          (regions?.barred?.(result.relay) || !current() || !guard.get(result.relay)?.())
        ) {
          result.socket.close(1000)
          result = await dial()
        }
        if (result.kind === 'aborted') throw new Error('Dialing is over')
        if (result.kind === 'joined') {
          const use = own.get(result.relay)
          if (use?.revoked) throw new RelayMissed('relay_not_allowed')
          const transport = await webSocketTransport(result.socket, true)
          joined = transport
          if (use) {
            if (use.revoked) {
              transport.close()
              throw new RelayMissed('relay_not_allowed')
            }
            // Keep watching through the handshake, standby and any data streams.
            kept = use
            use.close = () => transport.close()
            transport.onClose(() => this.release(use))
          } else {
            regions?.track?.(result.relay, transport)
            this.cloud.set(transport, result.relay)
            transport.onClose(() => this.cloud.delete(transport))
          }
          return { transport, relay: result.relay, own: !!use }
        }
        if (relays.length && relays.every(({ url }) => own.get(url)?.revoked)) {
          throw new RelayMissed('relay_not_allowed')
        }
        if (result.kind === 'offline') throw new RelayMissed('host_offline')
        if (result.kind === 'forbidden') throw new RelayMissed('wrong_account')
        throw new RelayMissed('unreachable')
      } finally {
        for (const use of own.values()) if (use !== kept) this.release(use)
      }
    }
  }
}
