import type { OwnRelayInit } from '@shared/host-control'
import type { RelayGroup, RelayRoutingMode } from '@shared/remote/relay'

export interface HostRelaySettings {
  enabled: boolean
  officialEnabled?: boolean
  communityEnabled?: boolean
  relayGroups?: RelayGroup[]
  mode?: RelayRoutingMode
  order?: string[]
  own: OwnRelayInit | null
  owns?: OwnRelayInit[]
  allowedRelayOrigins?: string[]
  regions?: string[] | null
}

/** Startup and live updates must carry the same relay policy, including an empty allowlist. */
export function relayFields(relay: HostRelaySettings) {
  return {
    enabled: relay.enabled,
    ...(relay.officialEnabled !== undefined ? { officialEnabled: relay.officialEnabled } : {}),
    ...(relay.communityEnabled !== undefined ? { communityEnabled: relay.communityEnabled } : {}),
    ...(relay.relayGroups !== undefined ? { relayGroups: relay.relayGroups } : {}),
    ...(relay.mode !== undefined ? { mode: relay.mode } : {}),
    ...(relay.order !== undefined ? { order: relay.order } : {}),
    own: relay.own,
    ...(relay.owns !== undefined ? { owns: relay.owns } : {}),
    ...(relay.allowedRelayOrigins && { allowedRelayOrigins: relay.allowedRelayOrigins }),
    regions: relay.regions ?? null,
  }
}
