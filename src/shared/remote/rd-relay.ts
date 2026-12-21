// These messages run inside the paired control channel. Both peers select and
// authorize the route locally. A binding carries no address or credential.
import { COMPUTER_LIVE_FEATURE } from './computer-live'
import { isRegionId } from './relay-regions'

export const RD_RELAY_FEATURE = 'rd-relay-v1'

/** Local only. Never forward this grant to the other peer or a renderer. */
export interface RdRelayGrant {
  id: string
  /** The dedicated HTTPS origin at the signed IP. */
  url: string
  pin: string
  name: string
  names?: Record<string, string>
  generation: number
  maxStreams: number
  token: string
  /** Unix milliseconds. */
  expiresAt: number
  /** Per-node pseudonyms used to check continuity on renewal. */
  account: string
  family: string
}

export interface RdRelayBinding {
  regionId: string
  generation: number
  viewerId: string
  /** Omitted only for the original Remote Desktop control and video pair. */
  purpose?: typeof COMPUTER_LIVE_FEATURE
}

const reasons = [
  'signed-out',
  'policy',
  'unavailable',
  'failed',
  'forbidden',
  'busy',
  'account-limit',
] as const

export type RdRelayReason = (typeof reasons)[number]
export type RdRelayPrepare = RdRelayBinding & { type: 'rd.prepare' }
export type RdRelayCancel = RdRelayBinding & { type: 'rd.cancel' }
export type RdRelayPrepared = RdRelayBinding & { type: 'rd.prepared'; reason?: RdRelayReason }

export function parseRdRelayBinding(value: unknown): RdRelayBinding | null {
  if (!value || typeof value !== 'object') return null
  const { regionId, generation, viewerId, purpose } = value as Record<string, unknown>
  if (!isRegionId(regionId) || regionId === 'main') return null
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
    return null
  }
  if (typeof viewerId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(viewerId)) return null
  if (purpose === undefined) return { regionId, generation, viewerId }
  if (purpose !== COMPUTER_LIVE_FEATURE) return null
  return { regionId, generation, viewerId, purpose }
}

export function sameRdRelayBinding(a: RdRelayBinding, b: RdRelayBinding): boolean {
  return (
    a.regionId === b.regionId &&
    a.generation === b.generation &&
    a.viewerId === b.viewerId &&
    a.purpose === b.purpose
  )
}

export function parseRdRelayPrepared(value: unknown): RdRelayPrepared | null {
  const binding = parseRdRelayBinding(value)
  if (!binding) return null
  const { type, reason } = value as Record<string, unknown>
  if (type !== 'rd.prepared') return null
  if (reason === undefined) return { type, ...binding }
  const known = reasons.find((entry) => entry === reason)
  return known ? { type, ...binding, reason: known } : null
}
