export const REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY = 'audio.listen';
export const REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY = 'audio.mute';

export type RemoteDesktopMuteState = 'off' | 'on' | 'local' | 'unsupported';

export interface RemoteDesktopMuteRequest {
  type: typeof REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY;
  on: boolean;
}

export interface RemoteDesktopMuteStatus {
  state: RemoteDesktopMuteState;
  requested: boolean;
  denied: boolean;
}

export function hasRemoteDesktopMuteCapability(capabilities: unknown): boolean {
  return Array.isArray(capabilities) &&
    capabilities.includes(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY) &&
    capabilities.includes(REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY);
}

export function isRemoteDesktopMuteState(value: unknown): value is RemoteDesktopMuteState {
  return value === 'on' || value === 'off' || value === 'local' || value === 'unsupported';
}

export function parseRemoteDesktopMuteStatus(message: unknown): RemoteDesktopMuteStatus | null {
  if (!message || typeof message !== 'object') return null;
  const msg = message as Record<string, unknown>;
  if (msg.type !== 'audio.mute.state' || !isRemoteDesktopMuteState(msg.state) ||
    typeof msg.requested !== 'boolean' || (msg.denied !== undefined && msg.denied !== true)) {
    return null;
  }
  return {
    state: msg.state,
    requested: msg.requested,
    denied: msg.denied === true,
  };
}
