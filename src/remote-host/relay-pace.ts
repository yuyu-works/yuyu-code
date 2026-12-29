import {
  RelayPace as SharedPace,
  type PaceMemory,
  type RelayPaceOptions,
} from '@shared/remote/relay-pace'
import { observeNetwork, type NetworkSnapshot } from './network-print'

// On a slow relay, a dozen returning senders can keep taps waiting even with small first pieces.
const MIN_REUSE_PACE = 4_000
const REUSE_MS = 10 * 60_000
const recent = new Map<string, { at: number; pace: number; network: NetworkSnapshot }>()

// A relay-only host may have neither a client nor a direct listener. Use
// existing replies there too, sharing one interface read across busy lanes.
const NETWORK_SAMPLE_MS = 250
let lastSample = -Infinity

type Route = [side: 'host' | 'client' | 'upload', relay: string, peer: string]

export function paceMemory(route: Route): PaceMemory {
  const key = JSON.stringify(route)
  const network = observeNetwork()
  const now = Date.now()
  for (const [id, last] of recent) {
    if (last.network !== network || now < last.at || now - last.at >= REUSE_MS) recent.delete(id)
  }
  const last = recent.get(key)
  return {
    initial: last && last.pace * 0.75,
    sample(at) {
      if (at < lastSample || at - lastSample >= NETWORK_SAMPLE_MS) {
        observeNetwork()
        lastSample = at
      }
    },
    save(pace, falling) {
      recent.delete(key)
      if (network.print && network === observeNetwork() && pace >= MIN_REUSE_PACE && !falling) {
        recent.set(key, { at: Date.now(), pace, network })
      }
    },
  }
}

export class RelayPace extends SharedPace {
  constructor({ route, ...options }: RelayPaceOptions & { route?: Route }) {
    super({ ...options, memory: route ? paceMemory(route) : undefined })
  }
}
