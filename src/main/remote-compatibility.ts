import { formatPortErrorMessage, isPortError } from '@shared/port-rpc'
import type { HostStatus } from '@shared/remote/hosts'
import type { FromSession } from '@shared/thread'

/** A missing snapshot or a host hidden by an account switch cannot prove unpairing. */
export function isUnpairedHost(
  knownHosts: readonly HostStatus[] | null | undefined,
  hostId: string,
): boolean {
  return knownHosts != null && !knownHosts.some((host) => host.id === hostId && !host.removed)
}

/** A coded business error can quote a path such as "offline/closed". Only use the
 * old transport text for failures without a specific RPC diagnosis. */
export function isRemoteOfflineError(error: unknown, message: string): boolean {
  if (isPortError(error)) {
    if (error.code === 'host_offline' || error.code === 'host_restarted') return true
    if (error.code !== 'internal' && error.code !== 'unavailable') return false
  }
  return /offline|closed|disconnect|unavailable|not open/i.test(message)
}

// Legacy peers have no field code. Match a whole diagnostic: a role, path or Git ref
// quoted inside another error can itself be the name of a compatibility field.
export function unsupportedField(error: unknown): string | undefined {
  if (!isPortError(error) || error.code !== 'invalid_params') return undefined
  const message = error.message.trim()
  const prefix =
    /^(?:unknown|unrecognized|unexpected|unsupported)\s+(?:field|property|param(?:eter)?|key)s?(?:\s*[:=]\s*|\s+)(["'`]?)(\w+|remoteStartedBy\.tools)\1\.?$/i
  const suffix =
    /^(["'`]?)(\w+|remoteStartedBy\.tools)\1\s+(?:is\s+)?(?:unknown|unrecognized|unexpected|not supported|unsupported)\.?$/i
  return (prefix.exec(message) ?? suffix.exec(message))?.[2]
}

export function hasOutsideOrigin(from: FromSession): boolean {
  return (
    from.outside === true ||
    from.turnOrigin === 'outside' ||
    from.ceiling != null ||
    from.webhookCall !== undefined ||
    from.channelMessage !== undefined
  )
}

/** Older peers sometimes named the missing RPC instead of sending unknown_method. */
export function isUnknownRemoteMethod(error: unknown, method: string): boolean {
  if (isPortError(error)) return error.code === 'unknown_method'
  const message = formatPortErrorMessage(error).trim()
  if (/^(?:unknown method|no handler|not implemented)\.?$/i.test(message)) return true
  const missing = /^(?:unknown method|no handler for|not implemented)[: ]+(['"`]?)([\w.]+?)\1\.?$/i
  return missing.exec(message)?.[2] === method
}

/** The session bridge also spoke to peers that used not_found or invalid_params for a missing RPC. */
export function isUnsupportedMethodError(error: unknown, method: string): boolean {
  if (isUnknownRemoteMethod(error, method)) return true
  if (isPortError(error) && error.code !== 'invalid_params' && error.code !== 'not_found') {
    return false
  }
  const message = formatPortErrorMessage(error).trim()
  if (!isPortError(error) && /^method not found\.?$/i.test(message)) return true
  const prefix = /^(?:unknown method|method not found|no handler for)[: ]+(['"`]?)([\w.]+?)\1\.?$/i
  if (prefix.exec(message)?.[2] === method) return true
  const suffix = /^(?:method )?(['"`]?)([\w.]+)\1 (?:is )?not (supported|implemented)\.?$/i
  const match = suffix.exec(message)
  return (
    match?.[2] === method &&
    (match[3]?.toLowerCase() === 'implemented' ||
      (isPortError(error) && error.code === 'invalid_params'))
  )
}
