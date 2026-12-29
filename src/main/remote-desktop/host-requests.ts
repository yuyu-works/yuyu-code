import { desktopReason } from '@shared/message-templates'
import { PortRequestError, type PortError } from '@shared/port-rpc'
import type { RemoteDesktopTransportHint } from '@shared/remote-desktop'
import type { RemoteDesktopCaller } from './host-service'

export function asRecord(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {}
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw new PortRequestError({ code: 'invalid_params', message: 'params must be an object' })
  }
  return params as Record<string, unknown>
}

export function requireViewerId(record: Record<string, unknown>): string {
  const id = record.viewerId
  if (typeof id !== 'string' || id.trim().length === 0 || id.length > 128) {
    throw new PortRequestError({
      code: 'invalid_params',
      message: 'viewerId must be a non-empty string',
    })
  }
  return id
}

export function transportHintFromVia(via: RemoteDesktopCaller['via']): RemoteDesktopTransportHint {
  if (via === 'p2p') return 'p2p'
  if (via === 'relay') return 'relay'
  return 'direct'
}

export function toPortError(error: unknown): PortError {
  if (error instanceof PortRequestError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.data !== undefined ? { data: error.data } : {}),
    }
  }
  return {
    code: 'internal',
    message: error instanceof Error && error.message ? error.message : String(error),
  }
}

/** The longest viewer id a device may name in `replaces`, as for a viewer over a node. */
const MAX_REPLACES_LENGTH = 128

export function replacesOf(value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim() : ''
  return id && id.length <= MAX_REPLACES_LENGTH ? id : null
}

export const viewerNotActive = (viewerId: string): PortRequestError =>
  new PortRequestError({
    code: 'not_found',
    message: `Remote Desktop viewer "${viewerId}" is not active`,
    data: desktopReason('rd_viewer_not_active', 'viewer_not_active'),
  })

export const ownerDisconnected = (): PortRequestError =>
  new PortRequestError({
    code: 'forbidden',
    message: 'The owner of this computer disconnected this Remote Desktop session',
    data: desktopReason('rd_owner_disconnected', 'owner_disconnected'),
  })
