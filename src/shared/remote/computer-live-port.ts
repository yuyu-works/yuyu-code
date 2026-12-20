import type { ComputerLiveCommand, ComputerLiveState } from './computer-live'

/** Host-only. The live port is tied to a particular paired session port. */
export interface ComputerLiveBinding {
  deviceId: string
  sessionId: string
  livePortId: string
}

export type ToComputerLive = { type: 'start' } | ComputerLiveCommand
export type FromComputerLive =
  { type: 'status'; state: ComputerLiveState } | { type: 'packet'; data: Uint8Array }
