import type { Fetch } from '../proxy-fetch'

class ProviderRedirectError extends TypeError {}

export function isProviderRedirectError(error: unknown): boolean {
  if (error instanceof ProviderRedirectError) return true
  if (!(error instanceof TypeError)) return false
  // The proxy transport and Node's fetch report redirect mode 'error' differently.
  return (
    error.message === 'unexpected redirect' ||
    (error.cause instanceof Error && error.cause.message === 'unexpected redirect')
  )
}

/** Never forward a provider request, including custom headers or query parameters, to a redirect. */
export function createProviderProbeFetch(fetch: Fetch): Fetch {
  return async (input, init) => {
    const response = await fetch(input, { ...init, redirect: 'error' })
    // Injected transports can return the redirect itself.
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel()
      throw new ProviderRedirectError('Blocked redirect from the provider endpoint.')
    }
    return response
  }
}
