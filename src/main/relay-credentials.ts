import { isDeepStrictEqual } from 'node:util'
import type { MainToRemoteHost } from '@shared/host-control'
import type { NodeTokens } from '@shared/remote/relay'
import { relayValidRemaining, type RelayGrant, type RelayDeadline } from '@shared/remote/relay-time'

type TokenMessage = Extract<MainToRemoteHost, { type: 'remote-host:token' }>

/** The same credentials go to a running remote host and to its replacement after a restart. */
export class RelayCredentials {
  private current: TokenMessage = {
    type: 'remote-host:token',
    token: null,
    relay: null,
    nodes: {},
  }

  update(
    token: string | null,
    relay: string | null = null,
    nodes: NodeTokens = {},
    relayDeadline?: RelayDeadline,
    accessRefused = false,
    ordinary?: RelayGrant,
    suspended = false,
  ): TokenMessage | null {
    const next: TokenMessage = {
      type: 'remote-host:token',
      token,
      relay,
      nodes,
      ...(suspended ? { suspended } : {}),
      ...(relayDeadline ? { relayDeadline } : {}),
      ...(ordinary ? { ordinary } : {}),
      ...(accessRefused ? { accessRefused } : {}),
    }
    if (isDeepStrictEqual(this.current, next)) return null
    // Clock corrections update local deadlines in place. Compare against the last snapshot.
    this.current = structuredClone(next)
    return this.current
  }

  init() {
    const { token, relay, nodes, relayDeadline, accessRefused, ordinary } = structuredClone(
      this.current,
    )
    // A restart can outlast a token while renewal is pending. Older hosts ignore relayDeadline.
    const now = Date.now()
    const tick = Number(process.hrtime.bigint()) / 1e6
    const valid = !relayDeadline || relayValidRemaining(relayDeadline, now, tick) > 0
    const live = (entries: NodeTokens = {}) =>
      Object.fromEntries(
        Object.entries(entries).filter(([, node]) => relayValidRemaining(node, now, tick) > 0),
      )
    const nodeTokens = live(nodes)
    if (ordinary) {
      if (relayValidRemaining(ordinary.deadline, now, tick) <= 0) ordinary.token = null
      ordinary.nodeTokens = live(ordinary.nodeTokens)
    }
    return {
      token,
      relayToken: valid ? relay : null,
      nodeTokens,
      ...(valid && relayDeadline ? { relayDeadline } : {}),
      ...(ordinary ? { ordinary } : {}),
      ...(accessRefused ? { accessRefused } : {}),
    }
  }
}
