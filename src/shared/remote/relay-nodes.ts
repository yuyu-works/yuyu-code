import type { NodeToken, NodeTokens } from './relay'
import { relayValidRemaining } from './relay-time'

interface BindingRegion {
  id: string
  url: string
  pin?: string | null
  state?: string
}

/** A nonempty response replaces the entire map. Never re-anchor a retained node's lifetime. */
export function ordinaryNodes(
  previous: NodeTokens | undefined,
  incoming: NodeTokens,
  now: number,
  tick: number,
  refused?: (id: string, token: string) => boolean,
): NodeTokens {
  if (!previous) return incoming
  if (Object.keys(incoming).length) {
    if (!refused) return incoming
    const next = { ...incoming }
    for (const [id, node] of Object.entries(incoming)) {
      const old = previous[id]
      if (
        refused(id, node.token) &&
        old &&
        !refused(id, old.token) &&
        relayValidRemaining(old, now, tick) > 0
      )
        next[id] = old
    }
    return next
  }
  return Object.fromEntries(
    Object.entries(previous)
      .filter(([, node]) => relayValidRemaining(node, now, tick) > 0)
      .map(([id, node]) => [id, { ...node, retained: true }]),
  )
}

/** Remember the verified endpoint a grant belonged to, including the absence of a pin. */
export class NodeBindings {
  private readonly known = new Map<string, { token: string; url: string; pin?: string }>()

  update(nodes: NodeTokens, regions: BindingRegion[]): void {
    for (const [id, previous] of this.known) {
      const node = nodes[id]
      if (
        node?.token !== previous.token ||
        (node.retained &&
          !regions.some(
            (region) =>
              region.id === id &&
              region.url === previous.url &&
              (region.pin ?? undefined) === previous.pin &&
              (!region.state || region.state === 'active'),
          ))
      )
        this.known.delete(id)
    }
    for (const region of regions) {
      const node = nodes[region.id]
      if (node && !node.retained) this.accept(region, node)
    }
  }

  accept(region: BindingRegion, node: NodeToken): boolean {
    const { id, url } = region
    const pin = region.pin ?? undefined
    const previous = this.known.get(id)
    if (previous?.token === node.token) return previous.url === url && previous.pin === pin
    if (node.retained) return false
    this.known.set(id, { token: node.token, url, pin })
    return true
  }
}
