import { DEVICE_ID } from './device'
import type { HostStatus, KnownHost } from './hosts'
import { ACCOUNT_ATTACH_FEATURE } from './protocol'

export const TWO_WAY_FEATURE = 'two-way-pairing-v1'

export interface TwoWayTarget {
  kind: 'host' | 'device'
  id: string
}

export interface TwoWayPrompt {
  requestId: string
  name: string
  addedAt: number
  kind: TwoWayTarget['kind']
  expiresAt: number
}

const results = [
  'added',
  'rejected',
  'timeout',
  'offline',
  'unsupported',
  'disabled',
  'failed',
  'pending',
  'cooldown',
  'busy',
] as const
export type TwoWayResult = (typeof results)[number]

export function isTwoWayResult(value: unknown): value is TwoWayResult {
  return results.some((result) => result === value)
}

export function isTwoWayTarget(value: unknown): value is TwoWayTarget {
  if (!value || typeof value !== 'object') return false
  const { kind, id } = value as Partial<TwoWayTarget>
  return (kind === 'host' || kind === 'device') && typeof id === 'string' && DEVICE_ID.test(id)
}

export function canPairTwoWay(peer: { kind: string; ssh?: unknown }): boolean {
  return peer.kind === 'desktop' && !peer.ssh
}

export function twoWayHostSupport({
  connection,
  ssh,
}: Pick<HostStatus, 'connection' | 'ssh'>): 'ineligible' | 'offline' | 'unsupported' | 'supported' {
  const features = connection.state === 'online' ? connection.features : undefined
  const kind = features?.includes(ACCOUNT_ATTACH_FEATURE) ? 'daemon' : 'desktop'
  if (!canPairTwoWay({ kind, ssh })) return 'ineligible'
  if (connection.state !== 'online') return 'offline'
  return features?.includes(TWO_WAY_FEATURE) ? 'supported' : 'unsupported'
}

export function twoWayDefault(
  host: Pick<KnownHost, 'account' | 'ssh'>,
  account: string | null,
  discoveredAccount?: string,
): boolean {
  // A welcome is a peer assertion. Only our own signed-in relay lookup can opt in.
  return !host.ssh && !!account && discoveredAccount === account && host.account === account
}
