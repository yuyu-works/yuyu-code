import type { Fetch } from '../proxy-fetch'

/** Balance and quota routes can canonicalize a trailing slash once, within the same deadline. */
export async function readProviderEndpoint(
  fetchFn: Fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  const request = { method: 'GET', headers, redirect: 'manual', signal } as const
  const response = await fetchFn(url, request)
  if (![301, 302, 307, 308].includes(response.status)) return response
  const location = response.headers.get('location')
  if (!location) return response

  const current = new URL(url)
  const next = URL.parse(location, current)
  if (
    !next ||
    next.username ||
    next.password ||
    next.origin !== current.origin ||
    next.search !== current.search ||
    next.hash !== current.hash ||
    (next.pathname !== current.pathname + '/' && current.pathname !== next.pathname + '/')
  ) {
    return response
  }

  void response.body?.cancel()
  return fetchFn(next.href, request)
}
