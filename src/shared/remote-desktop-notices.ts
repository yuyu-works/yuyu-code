export const REMOTE_DESKTOP_NOTICE_CODES = [
  'uipi_blocked',
  'uipi_cleared',
  'permission_lost',
  'encoder_fallback',
  'display_waiting',
  'capture_failed',
  'display_ready',
  'display_asleep',
  'no_active_display',
  'screen_saver_view_only',
  'screen_saver_protected',
  'screen_saver_active',
  'screen_saver_cleared',
  'screen_locked',
  'screen_unlocked',
] as const
export type RemoteDesktopNoticeCode = (typeof REMOTE_DESKTOP_NOTICE_CODES)[number]

export interface RemoteDesktopNotice<Extra extends string = never> {
  code: RemoteDesktopNoticeCode | Extra
  message: string
  /** On screen_locked, the last sequence before the locked capture. */
  afterSeq?: number
}

/** Only these conditions suspend the first-picture deadline. A slow display still has to deliver. */
export const REMOTE_DESKTOP_PICTURELESS_NOTICES: ReadonlySet<RemoteDesktopNoticeCode> = new Set([
  'display_asleep',
  'no_active_display',
  'capture_failed',
  'screen_saver_view_only',
  'screen_saver_protected',
  'screen_saver_active',
] as const)

/** The notices that only end earlier ones, and which ones they end. */
const REMOTE_DESKTOP_NOTICE_ENDS: Partial<
  Record<RemoteDesktopNoticeCode, readonly RemoteDesktopNoticeCode[]>
> = {
  uipi_cleared: ['uipi_blocked'],
  display_ready: ['display_waiting', 'capture_failed'],
  screen_saver_cleared: ['screen_saver_view_only', 'screen_saver_protected', 'screen_saver_active'],
  screen_unlocked: ['screen_locked'],
}

/**
 * The notice a viewer shows after `next` arrives. A code this version does not know, from a newer
 * host, leaves the shown one alone.
 */
export function remoteDesktopNoticeAfter<T extends { code: RemoteDesktopNoticeCode }>(
  shown: T | null,
  next: T,
  hasPicture = false,
): T | null {
  if (!isRemoteDesktopNoticeCode(next.code)) return shown
  if (next.code === 'encoder_fallback' && shown) return shown
  if (
    next.code === 'display_waiting' &&
    (hasPicture || (shown && shown.code !== 'encoder_fallback'))
  )
    return shown
  const ends = REMOTE_DESKTOP_NOTICE_ENDS[next.code]
  if (!ends) return next
  return shown && ends.includes(shown.code) ? null : shown
}

export function isRemoteDesktopNoticeCode(value: unknown): value is RemoteDesktopNoticeCode {
  return (
    typeof value === 'string' && (REMOTE_DESKTOP_NOTICE_CODES as readonly string[]).includes(value)
  )
}
