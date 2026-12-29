import type { RemoteHostStatus } from '@shared/host-control'
import { isDirectStatus } from '@shared/remote/address'
import { parseRelayRegionStatuses, parseRelayStatuses } from '@shared/remote/relay-host'

const MAX_DEVICES = 1000

export function isRemoteHostStatus(value: unknown): value is RemoteHostStatus {
  if (typeof value !== 'object' || value === null) return false
  const {
    publicKey,
    plainTextKey,
    devices,
    online,
    refused,
    direct,
    relays,
    officialRelays,
    communityRelays,
    availableRelays,
  } = value as Record<string, unknown>
  return (
    parseRelayStatuses(relays) !== null &&
    (officialRelays === undefined || parseRelayStatuses(officialRelays) !== null) &&
    (communityRelays === undefined || parseRelayStatuses(communityRelays) !== null) &&
    (availableRelays === undefined || parseRelayRegionStatuses(availableRelays) !== null) &&
    typeof publicKey === 'string' &&
    typeof plainTextKey === 'boolean' &&
    Array.isArray(devices) &&
    devices.length <= MAX_DEVICES &&
    devices.every(
      (device: unknown) =>
        typeof device === 'object' &&
        device !== null &&
        typeof (device as { id?: unknown }).id === 'string' &&
        typeof (device as { name?: unknown }).name === 'string',
    ) &&
    Array.isArray(online) &&
    online.length <= MAX_DEVICES &&
    online.every((id) => typeof id === 'string') &&
    typeof refused === 'number' &&
    Number.isSafeInteger(refused) &&
    refused >= 0 &&
    isDirectStatus(direct)
  )
}
