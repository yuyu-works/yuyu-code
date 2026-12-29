// Display helpers for generic provider HTTP errors without duplicating masked status stubs.

const REDACTED_MARKER = '[REDACTED]'

function matchesMaskedStatus(pattern: string, target: string): boolean {
  if (pattern.length === 0 || pattern.length > target.length) return false
  let prev = new Array<boolean>(target.length + 1).fill(false)
  prev[0] = true
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    const next = new Array<boolean>(target.length + 1).fill(false)
    if (ch === '*') {
      let seen = false
      for (let j = 1; j <= target.length; j++) {
        if (prev[j - 1]) seen = true
        next[j] = seen
      }
    } else {
      for (let j = 1; j <= target.length; j++) {
        next[j] = prev[j - 1]! && target[j - 1] === ch
      }
    }
    prev = next
  }
  return prev[target.length] === true
}

/**
 * Whether `rawMessage` is only the HTTP status code or a redacted form of it (such as `HTTP *00`
 * after a short header value like `5` was masked during cache reload).
 */
export function isStatusOnlyProviderError(
  rawMessage: string | null | undefined,
  httpStatus: number | null | undefined,
): boolean {
  if (typeof httpStatus !== 'number' || !Number.isFinite(httpStatus) || httpStatus <= 0) {
    return false
  }
  const normalized = rawMessage?.trim().replaceAll(REDACTED_MARKER, '*') ?? ''
  if (!normalized) return true
  const lower = normalized.toLowerCase()
  const code = String(Math.trunc(httpStatus))
  return matchesMaskedStatus(lower, `http ${code}`) || matchesMaskedStatus(lower, code)
}

/**
 * Resolves the primary detail line and optional secondary server message for generic provider
 * errors. Prefers the structured `httpStatus` and omits `rawMessage` when it only repeats or
 * redacts that status code.
 */
export function resolveGenericProviderError(
  httpStatus: number | null | undefined,
  rawMessage: string | null | undefined,
  formatStatusDetail: (status: number | '') => string,
  extractServerDetail: (raw?: string | null) => string | null = (raw) => raw?.trim() || null,
): { detail: string; serverDetail: string | null } {
  if (typeof httpStatus === 'number' && Number.isFinite(httpStatus) && httpStatus > 0) {
    const detail = formatStatusDetail(httpStatus)
    if (isStatusOnlyProviderError(rawMessage, httpStatus)) {
      return { detail, serverDetail: null }
    }
    const extracted = extractServerDetail(rawMessage)
    if (!extracted || isStatusOnlyProviderError(extracted, httpStatus)) {
      return { detail, serverDetail: null }
    }
    return { detail, serverDetail: extracted }
  }
  return {
    detail: rawMessage?.trim() || formatStatusDetail(''),
    serverDetail: null,
  }
}
