import type { TFunction } from 'i18next'
import {
  isRemoteDesktopErrorReason,
  type RemoteDesktopErrorReason,
  type RemoteDesktopViewerError,
} from '@shared/remote-desktop'
import { errorMessage } from '@renderer/lib/host'
import { hostWords } from '@renderer/lib/host-words'

export type P2pReasonCopyKey =
  | 'viewer.p2p.symmetricNat'
  | 'viewer.p2p.udpBlocked'
  | 'viewer.p2p.timeout'
  | 'viewer.p2p.rateLimited'
  | 'viewer.p2p.unsupported'
  | 'viewer.p2p.iceFailed'
  | 'yuyu:p2p.noStun'

export function p2pReasonCopyKey(reason: string | undefined): P2pReasonCopyKey {
  switch (reason) {
    case 'symmetric_nat':
      return 'viewer.p2p.symmetricNat'
    case 'udp_blocked':
      return 'viewer.p2p.udpBlocked'
    case 'no_stun':
      return 'yuyu:p2p.noStun'
    case 'timeout':
      return 'viewer.p2p.timeout'
    case 'rate_limited':
      return 'viewer.p2p.rateLimited'
    case 'unsupported':
      return 'viewer.p2p.unsupported'
    default:
      return 'viewer.p2p.iceFailed'
  }
}

export function remoteDesktopErrorReasonFromCode(
  code: string | undefined,
): RemoteDesktopErrorReason | null {
  switch (code) {
    case 'timeout':
      return 'connect_timeout'
    case 'host_offline':
      return 'host_offline'
    case 'unsupported':
      return 'host_unsupported'
    case 'busy':
      return 'window_viewer_busy'
    default:
      return null
  }
}

/** Formats a Remote Desktop viewer error from its structured reason/code before falling back to raw text. */
export function formatRemoteDesktopViewerError(
  error: RemoteDesktopViewerError | null | undefined,
  t: TFunction<readonly ['remoteDesktop', 'yuyu']>,
): string {
  if (!error) return ''
  if (error.code === 'frame_timeout') {
    return t('yuyu:remoteDesktop.frameTimeout')
  }
  if (isRemoteDesktopErrorReason(error.errorReason)) {
    return t(`viewer.errors.${error.errorReason}`)
  }
  if (error.p2pReason) {
    return t(p2pReasonCopyKey(error.p2pReason))
  }
  const byCode = remoteDesktopErrorReasonFromCode(error.code)
  if (byCode) {
    return t(`viewer.errors.${byCode}`)
  }
  const trimmed = error.message?.trim() ?? ''
  return hostWords(trimmed, error.reason, error.params) || t('viewer.errors.failed')
}

/** Formats a rejected Remote Desktop RPC request using its structured error reason when present. */
export function formatRemoteDesktopRequestError(
  error: unknown,
  t: TFunction<'remoteDesktop'>,
): string {
  const data =
    typeof error === 'object' && error !== null && 'data' in error
      ? (error as { data?: unknown }).data
      : null
  const reason =
    typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as { errorReason?: unknown }).errorReason
      : undefined
  if (isRemoteDesktopErrorReason(reason)) {
    return t(`viewer.errors.${reason}`)
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined
  const byCode = typeof code === 'string' ? remoteDesktopErrorReasonFromCode(code) : null
  if (byCode) {
    return t(`viewer.errors.${byCode}`)
  }
  return errorMessage(error)
}
