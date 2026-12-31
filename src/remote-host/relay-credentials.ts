import {
  nodeOfToken,
  parseNodeTokens,
  relayTokenGroups,
  type NodeToken,
  type NodeTokens,
  type RelayGroup,
} from '@shared/remote/relay'
import {
  relayValidity,
  relayValidRemaining,
  type RelayGrant,
  type RelayDeadline,
} from '@shared/remote/relay-time'
import { RelayRefusals } from '@shared/remote/relay-refusals'

/** The parent renews these. Check them again here when a connection actually needs one. */
export class RelayCredentials {
  login = 0
  suspended = false
  access: string | null = null
  rdNodes: NodeTokens = {}
  private ordinary: RelayGrant | undefined
  groups: RelayGroup[] | null = null
  private main: string | null = null
  private deadline?: RelayDeadline
  private accessRefused = false
  private readonly refused = new RelayRefusals()

  replace(
    access: string | null,
    relay?: string | null,
    nodes?: NodeTokens,
    deadline?: RelayDeadline,
    accessRefused = false,
    ordinary?: RelayGrant,
  ): void {
    if (!this.access && access) this.login++
    if (access !== this.access) this.accessRefused = false
    if (accessRefused === true || (access && this.refused.rejected('', access)))
      this.accessRefused = true
    this.access = typeof access === 'string' && access.length > 0 ? access : null
    if (!this.access) {
      this.login++
      this.refused.clear()
    }
    this.main = this.access && typeof relay === 'string' && relay.length > 0 ? relay : null
    if (this.main && this.refused.rejected('', this.main)) this.main = null
    this.deadline = undefined
    this.ordinary =
      this.access &&
      ordinary &&
      (ordinary.token === null || typeof ordinary.token === 'string') &&
      Number.isSafeInteger(ordinary.deadline?.expiresAt) &&
      Number.isFinite(ordinary.deadline?.monotonicUntil)
        ? { ...ordinary, nodeTokens: parseNodeTokens(ordinary.nodeTokens, 'ipc') }
        : undefined
    this.rdNodes = this.access ? parseNodeTokens(nodes, 'ipc') : {}
    if (this.refused.size) {
      this.rdNodes = Object.fromEntries(
        Object.entries(this.rdNodes).filter(([id, node]) => !this.refused.rejected(id, node.token)),
      )
    }
    // Surviving nodes still belong to the pool of their original grant.
    if (this.relay || !this.hasNodes) this.groups = relayTokenGroups(this.relay)
    if (!this.main || deadline === undefined) return
    if (!Number.isSafeInteger(deadline?.expiresAt) || !Number.isFinite(deadline?.monotonicUntil)) {
      this.main = null
      return
    }
    const { expiresAt, monotonicUntil } = deadline
    const localExpiresAt = Number.isSafeInteger(deadline.localExpiresAt)
      ? deadline.localExpiresAt!
      : expiresAt
    const validUntil = relayValidity(
      deadline.validUntil,
      expiresAt,
      Date.now() + expiresAt - localExpiresAt,
    )
    this.deadline = { expiresAt, localExpiresAt, monotonicUntil, validUntil }
  }

  get ordinaryNodes(): NodeTokens {
    const ordinary = this.ordinary?.nodeTokens
    const nodes: Record<string, NodeToken> = {}
    if (!ordinary) return nodes
    const tick = Number(process.hrtime.bigint()) / 1e6
    for (const [id, node] of Object.entries(ordinary)) {
      if (!this.refused.rejected(id, node.token) && relayValidRemaining(node, Date.now(), tick) > 0)
        nodes[id] = node
    }
    return nodes
  }

  get relay(): string | null {
    const grant = this.ordinary
    if (grant?.token) {
      const tick = Number(process.hrtime.bigint()) / 1e6
      if (
        !this.refused.rejected('', grant.token) &&
        relayValidRemaining(grant.deadline, Date.now(), tick) > 0
      )
        return grant.token
      grant.token = null
    }
    return this.rdRelay
  }

  get rdRelay(): string | null {
    if (this.main && this.deadline) {
      const tick = Number(process.hrtime.bigint()) / 1e6
      if (!(relayValidRemaining(this.deadline, Date.now(), tick) > 0)) this.main = null
    }
    return this.main
  }

  get hasNodes(): boolean {
    return Object.keys(this.rdNodes).length > 0 || Object.keys(this.ordinaryNodes).length > 0
  }

  /** A refused access token still identifies the login but must not be sent to the relay. */
  forRelay(token: string | null): string | null {
    return this.suspended || (this.accessRefused && token === this.access) ? null : token
  }

  refuseMain(token: string): boolean {
    if (!this.access || this.refused.rejected('', token)) return false
    this.refused.add('', token)
    if (token === this.relay || token === this.main) {
      if (this.main === token) this.main = null
      if (this.ordinary?.token === token) this.ordinary.token = null
    } else if (token === this.access && !this.accessRefused) this.accessRefused = true
    return true
  }

  /** Match the actual token sent, even if the node list changed while dialing. */
  refuseNode(token: string): string | null {
    const id = nodeOfToken(token)
    if (!this.access || !id || this.refused.rejected(id, token)) return null
    this.refused.add(id, token)
    const drop = (nodes: NodeTokens) => {
      if (nodes[id]?.token !== token) return nodes
      const next = { ...nodes }
      delete next[id]
      return next
    }
    if (this.ordinary?.nodeTokens) this.ordinary.nodeTokens = drop(this.ordinary.nodeTokens)
    this.rdNodes = drop(this.rdNodes)
    return id
  }
}
