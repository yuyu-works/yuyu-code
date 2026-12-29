// Display helpers for generic provider HTTP errors without duplicating masked status stubs.

const REDACTED_MARKER = '[REDACTED]'
const MAX_PLAIN_SERVER_DETAIL_CHARS = 180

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
  const normalized =
    rawMessage?.trim().replace(/\s+/g, ' ').replaceAll(REDACTED_MARKER, '*') ?? ''
  if (!normalized) return true
  const lower = normalized.toLowerCase()
  const code = String(Math.trunc(httpStatus))
  return matchesMaskedStatus(lower, `http ${code}`) || matchesMaskedStatus(lower, code)
}

/**
 * Resolves the primary detail line and optional secondary plain-text server message for generic
 * provider errors. Never parses or decodes host-redacted error bodies; omits the second line only
 * when the raw message is empty or solely repeats/masks the same HTTP status code.
 */
export function resolveGenericProviderError(
  httpStatus: number | null | undefined,
  rawMessage: string | null | undefined,
  formatStatusDetail: (status: number | '') => string,
): { detail: string; serverDetail: string | null } {
  const trimmed = rawMessage?.trim() ?? ''
  if (typeof httpStatus === 'number' && Number.isFinite(httpStatus) && httpStatus > 0) {
    const detail = formatStatusDetail(httpStatus)
    if (!trimmed || isStatusOnlyProviderError(trimmed, httpStatus)) {
      return { detail, serverDetail: null }
    }
    const plain = trimmed.replace(/\s+/g, ' ')
    const serverDetail =
      plain.length > MAX_PLAIN_SERVER_DETAIL_CHARS
        ? `${plain.slice(0, MAX_PLAIN_SERVER_DETAIL_CHARS - 1)}…`
        : plain
    return { detail, serverDetail }
  }
  return {
    detail: trimmed || formatStatusDetail(''),
    serverDetail: null,
  }
}
