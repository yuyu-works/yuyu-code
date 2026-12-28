import type { ProviderErrorKind, ProviderTestOutcome } from '@shared/providers'

export const INSUFFICIENT_BALANCE_BODY_RE =
  /insufficient[_\s-]?(?:account[_\s-]?)?(?:balance|quota|credit)|quota[_\s-]?exceeded|out of credits|pre-?deduct.*quota|余额不足|额度不足|预扣费额度失败/i

const REGION_BLOCKED_BODY_RE =
  /\bcountry, region, or territory not supported\b|\bregion_unavailable\b|\bunsupported_country|\bunsupported_location\b|\blocation is not supported\b|\b(?:unavailable|unsupported|not\s+(?:currently\s+)?(?:available|supported|allowed))\s+(?:in|from)\s+(?:your|unsupported)\s+(?:current\s+)?(?:countr|region|location|territor)|(?:当前|所在|您的|你的)的?(?:国家|地区)[^\n。！？；;]{0,16}(?:不可用|不支持|无法使用|未开放|受限)|不支持[^\n。！？；;]{0,8}所在的?(?:国家|地区)/i

/**
 * Whether the server refused where the request came from, usually the exit of a proxy. It answers so
 * before it looks at the key; Google does it with 400.
 */
export function isRegionRefusal(status: number, bodyText: string): boolean {
  return (
    (status === 400 || status === 403 || status === 451) && REGION_BLOCKED_BODY_RE.test(bodyText)
  )
}

export function classifyHttpError(
  status: number,
  bodyText: string,
): {
  outcome: ProviderTestOutcome
  errorKind: ProviderErrorKind
} {
  if (isRegionRefusal(status, bodyText)) return { outcome: 'error', errorKind: 'region_blocked' }
  if (status === 401) return { outcome: 'auth_error', errorKind: 'auth_invalid' }
  if (status === 402) return { outcome: 'error', errorKind: 'insufficient_balance' }
  if (status === 403) {
    if (INSUFFICIENT_BALANCE_BODY_RE.test(bodyText)) {
      return { outcome: 'error', errorKind: 'insufficient_balance' }
    }
    return { outcome: 'auth_error', errorKind: 'auth_forbidden' }
  }
  if (status === 429) {
    // OpenAI's words for an account or key with nothing left to spend, which waiting does not fix.
    const spent = /insufficient_quota|key_quota_exhausted/i.test(bodyText)
    return { outcome: 'error', errorKind: spent ? 'insufficient_balance' : 'rate_limited' }
  }
  if (status === 404) return { outcome: 'no_models_endpoint', errorKind: 'invalid_address' }
  if (status === 400 || status === 422) {
    if (
      /invalid[_\s-]?api[_\s-]?key|unauthorized|authentication[_\s-]?error|incorrect api key/i.test(
        bodyText,
      )
    ) {
      return { outcome: 'auth_error', errorKind: 'auth_invalid' }
    }
    if (INSUFFICIENT_BALANCE_BODY_RE.test(bodyText)) {
      return { outcome: 'error', errorKind: 'insufficient_balance' }
    }
  }
  return { outcome: 'error', errorKind: 'error' }
}
