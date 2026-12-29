import type { Platform } from './platform'
import { PRIVACY_SCREEN } from './yuyu/features'

// Windows Task View can show window thumbnails above the cover.
export function offersPrivacyScreen(platform: Platform | undefined): boolean {
  return PRIVACY_SCREEN && platform === 'darwin'
}

/** Only the host can advertise this in session.ready, never the capture program. */
export const REMOTE_DESKTOP_PRIVACY_CAPABILITY = 'privacy.screen'

/** Any viewer may cover or retry. Uncovering requires permission and never locks the screen. */
export interface RemoteDesktopSetPrivacy {
  type: 'session.setPrivacy'
  on: boolean
}

/**
 * Report after each ready, on either field changing and within three seconds of every request,
 * even a refused one. Only report a settled state. A controller can always uncover the screen,
 * a read-only viewer only if it covered the screen itself.
 */
export interface RemoteDesktopPrivacyChanged {
  type: 'privacy.changed'
  state: 'off' | 'on' | 'failed'
  removable: boolean
}

/** Older viewers use these to show and clear a warning. New viewers use privacy.changed alone. */
export type RemoteDesktopPrivacyNoticeCode = 'privacy_uncovered' | 'privacy_covered'

export interface RemoteDesktopPrivacy {
  state: RemoteDesktopPrivacyChanged['state']
  removable: boolean
  /** The requested cover, separate from the last report so a retry keeps the warning visible. */
  pending: boolean | null
}

type PrivacyEvent =
  | { type: 'session.ready'; capabilities?: unknown }
  | { type: 'privacy.changed'; state?: unknown; removable?: unknown }
  | { type: 'timeout' | 'reconnecting' | 'ended' }

export function privacyAfter(
  current: RemoteDesktopPrivacy | null,
  event: PrivacyEvent,
): RemoteDesktopPrivacy | null {
  switch (event.type) {
    case 'ended':
      return null
    case 'privacy.changed':
      if (!current) return null
      return {
        state: event.state === 'on' || event.state === 'failed' ? event.state : 'off',
        removable: event.removable === true,
        pending: null,
      }
    case 'session.ready':
      if (
        !Array.isArray(event.capabilities) ||
        !event.capabilities.includes(REMOTE_DESKTOP_PRIVACY_CAPABILITY)
      )
        return null
      return current
        ? { ...current, pending: null }
        : { state: 'off', removable: false, pending: null }
    case 'reconnecting':
    case 'timeout':
      return current && { ...current, pending: null }
  }
}

export function privacyButton(privacy: RemoteDesktopPrivacy, live: boolean, isWeb: boolean) {
  const covered = privacy.state === 'on'
  return {
    visible: isWeb === false,
    pressed: privacy.pending ?? covered,
    disabled: !live || privacy.pending !== null || (covered && !privacy.removable),
    warning: live && privacy.state === 'failed',
  }
}

export function pressPrivacy(
  privacy: RemoteDesktopPrivacy | null,
  live: boolean,
  isWeb: boolean,
): { privacy: RemoteDesktopPrivacy; message: RemoteDesktopSetPrivacy } | null {
  if (!privacy) return null
  const button = privacyButton(privacy, live, isWeb)
  if (!button.visible || button.disabled) return null
  const on = privacy.state !== 'on'
  return { privacy: { ...privacy, pending: on }, message: { type: 'session.setPrivacy', on } }
}
