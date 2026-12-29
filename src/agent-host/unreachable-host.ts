// The refusals for a paired computer nothing can be sent to now, and on-demand wake helper.

import type {
  HostBridgeAnswer,
  HostBridgeCall,
  HostBridgeRef,
  HostBridgeTarget,
} from '@shared/host-dispatch'
import { hostReachable, hostsUnansweredText, unreachableText } from '@shared/host-reach'
import { HostError } from './errors'

export function requireReachable(host: HostBridgeRef): void {
  if (hostReachable(host)) return
  throw new HostError('unavailable', unreachableText(host, `Host "${host.name}" is offline.`))
}

/** A named computer that may well be paired, while the paired ones cannot be asked for. */
export function hostsUnanswered(hostRef: string, paused: boolean): HostError {
  const why = hostsUnansweredText(paused)
  return new HostError('unavailable', `Host "${hostRef}" cannot be looked up. ${why}`)
}

/**
 * Wakes a standby `on_demand` target through the host bridge. Only a full response
 * can replace the cached agents and load.
 */
export async function wakeStandbyTarget(
  picked: HostBridgeTarget,
  bridge: ((call: HostBridgeCall) => Promise<HostBridgeAnswer>) | undefined,
  cache: HostBridgeTarget[],
  detail?: 'projects',
): Promise<HostBridgeTarget> {
  if (picked.self || picked.online || picked.stale || picked.paused) return picked
  if (!picked.onDemand || !picked.hostId || !bridge) return picked
  const answer = await bridge({
    kind: 'wake_host',
    hostId: picked.hostId,
    ...(detail ? { detail } : {}),
  })
  if (!answer.ok) {
    throw new HostError(
      'unavailable',
      answer.message || `Host "${picked.name}" could not be woken.`,
    )
  }
  const woken = answer.data as HostBridgeTarget | null
  if (!woken || typeof woken !== 'object' || woken.hostId !== picked.hostId) return picked
  if (detail) return woken
  const index = cache.findIndex((item) => item.hostId === woken.hostId)
  if (index >= 0) cache[index] = woken
  return woken
}
