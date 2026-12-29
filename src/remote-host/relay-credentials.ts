import {
  parseNodeTokens,
  relayTokenGroups,
  type NodeTokens,
  type RelayGroup,
} from '@shared/remote/relay'
import { relayValidity, relayValidRemaining, type RelayDeadline } from '@shared/remote/relay-time'
import { RelayRefusals } from '@shared/remote/relay-refusals'

/** The parent renews these. Check them again here when a connection actually needs one. */
export class RelayCredentials {
  access: string | null = null
  nodes: NodeTokens = {}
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
  ): void {
    if (access !== this.access) this.accessRefused = false
    if (accessRefused === true) this.accessRefused = true
    this.access = typeof access === 'string' && access.length > 0 ? access : null
    if (!this.access) this.refused.clear()
    this.main = this.access && typeof relay === 'string' && relay.length > 0 ? relay : null
    if (this.main && this.refused.rejected('', this.main)) this.main = null
    this.nodes = this.access ? parseNodeTokens(nodes, 'ipc') : {}
    if (this.refused.size) {
      this.nodes = Object.fromEntries(
        Object.entries(this.nodes).filter(([id, node]) => !this.refused.rejected(id, node.token)),
      )
    }
    this.deadline = undefined
    // Surviving nodes still belong to the pool of their original grant.
    if (this.main || !this.hasNodes) this.groups = relayTokenGroups(this.main)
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

  get relay(): string | null {
    if (this.main && this.deadline) {
      const tick = Number(process.hrtime.bigint()) / 1e6
      if (!(relayValidRemaining(this.deadline, Date.now(), tick) > 0)) this.main = null
    }
    return this.main
  }

  get hasNodes(): boolean {
    return Object.keys(this.nodes).length > 0
  }

  /** A refused access token still identifies the login but must not be sent to the relay. */
  forRelay(token: string | null): string | null {
    return this.accessRefused && token === this.access ? null : token
  }

  refuseMain(token: string): boolean {
    if (token === this.relay) {
      this.refused.add('', token)
      this.main = null
    } else if (token === this.access && !this.accessRefused) this.accessRefused = true
    else return false
    return true
  }

  /** Match the actual token sent, even if the node list changed while dialing. */
  refuseNode(token: string): string | null {
    const id = Object.keys(this.nodes).find((id) => this.nodes[id]?.token === token)
    if (!id) return null
    this.refused.add(id, token)
    const next = { ...this.nodes }
    delete next[id]
    this.nodes = next
    return id
  }
}
