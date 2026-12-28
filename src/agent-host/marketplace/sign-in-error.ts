import { t, type HostKey } from '../i18n'

const OAUTH_KINDS = new Set([
  'access_denied',
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'invalid_scope',
  'invalid_client_metadata',
  'invalid_redirect_uri',
  'unauthorized_client',
  'invalid_target',
  'unsupported_grant_type',
  'unsupported_response_type',
  'server_error',
  'temporarily_unavailable',
  'too_many_requests',
  'expired_token',
  'incorrect_client_credentials',
  'bad_refresh_token',
])

type Reason = Extract<HostKey, `marketConnect.${string}`>

/** A fixed sign-in category and an optional HTTP status for every client and the log. */
export class SignInError extends Error {
  readonly log: string

  constructor(
    readonly key: Reason,
    status?: unknown,
    code?: unknown,
  ) {
    const kind = typeof code === 'string' && OAUTH_KINDS.has(code) ? code : undefined
    const http =
      typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
        ? `HTTP ${status}`
        : undefined
    const detail = [kind, http].filter(Boolean).join(' ')
    super(t('marketConnect.retrySignIn', { reason: t(key), detail: detail ? ` (${detail})` : '' }))
    this.log = [kind ?? key.slice('marketConnect.'.length), http].filter(Boolean).join(' ')
  }
}

export function signInError(error: unknown, status?: number): SignInError {
  if (error instanceof SignInError) return error
  const fields = error as { status?: unknown; statusCode?: unknown; errorCode?: unknown } | null
  const http = status ?? fields?.status ?? fields?.statusCode
  if (error instanceof Error && error.name === 'McpEndpointError')
    return new SignInError('marketConnect.endpoint', http)
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    return new SignInError('marketConnect.timeout', http)
  if (fields?.errorCode) return new SignInError('marketConnect.refused', http, fields.errorCode)
  return new SignInError(
    error instanceof TypeError ? 'marketConnect.network' : 'marketConnect.failed',
    http,
  )
}

/** A saved renewal refusal may have been written by a different version. */
export function renewalMessage(saved: string): string {
  const [code, http, number] = saved.split(' ')
  const status = http === 'HTTP' ? Number(number) : undefined
  return new SignInError(
    code === 'renewExpired' ? 'marketConnect.renewExpired' : 'marketConnect.renewRefused',
    status,
    code,
  ).message
}
