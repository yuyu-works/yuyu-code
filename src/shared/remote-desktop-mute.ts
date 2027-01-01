export const AUDIO_MUTE = 'audio.mute'
export type MuteState = 'off' | 'on' | 'local' | 'unsupported'
export interface MuteRequest {
  type: typeof AUDIO_MUTE
  on: boolean
}

/** The output is shared, but requested refers only to the receiving viewer. */
export interface MuteStatus {
  type: 'audio.mute.state'
  state: MuteState
  requested: boolean
  denied?: true
}

export function parseMuteRequest(on: unknown): MuteRequest | null {
  return typeof on === 'boolean' ? { type: AUDIO_MUTE, on } : null
}

export function isMuteState(value: unknown): value is MuteState {
  return value === 'on' || value === 'off' || value === 'local' || value === 'unsupported'
}

export function isMuteStatus(value: unknown): value is MuteStatus {
  if (!value || typeof value !== 'object') return false
  const msg = value as Partial<MuteStatus>
  return (
    msg.type === 'audio.mute.state' &&
    isMuteState(msg.state) &&
    typeof msg.requested === 'boolean' &&
    (msg.denied === undefined || msg.denied === true)
  )
}
