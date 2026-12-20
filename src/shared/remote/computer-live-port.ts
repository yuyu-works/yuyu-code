import type { ComputerLiveCommand, ComputerLiveState } from './computer-live'
import { DEVICE_ID } from './device'

/** Host-only. The live port is tied to a particular paired session port. */
export interface ComputerLiveBinding {
  deviceId: string
  sessionId: string
  livePortId: string
}

export function isComputerLiveBinding(value: unknown): value is ComputerLiveBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { deviceId, sessionId, livePortId } = value as Record<string, unknown>
  return (
    Object.keys(value).length === 3 &&
    typeof deviceId === 'string' &&
    DEVICE_ID.test(deviceId) &&
    typeof sessionId === 'string' &&
    sessionId.length > 0 &&
    sessionId.length <= 256 &&
    typeof livePortId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(livePortId)
  )
}

export type ToComputerLive = { type: 'start' } | ComputerLiveCommand
export type FromComputerLive =
  { type: 'status'; state: ComputerLiveState } | { type: 'packet'; data: Uint8Array }
