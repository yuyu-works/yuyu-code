export const CODEX_DEVICE_PAGE = 'https://auth.openai.com/codex/device'
export const CODEX_DEVICE_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4,5}$/

// The CLI prints the initial browser link on its own line. Never accept a completed
// callback, a non-loopback redirect or credentials in place of a sign-in prompt.
export function isCodexLoginLink(text: string): boolean {
  if (!text.startsWith('https://auth.openai.com/oauth/authorize?') || /[#\s]/.test(text))
    return false
  const params = URL.parse(text)?.searchParams
  if (
    !params ||
    params.get('response_type') !== 'code' ||
    params.getAll('state').length !== 1 ||
    !params.get('state') ||
    !params.get('code_challenge')
  )
    return false
  const redirects = params.getAll('redirect_uri')
  if (
    redirects.length !== 1 ||
    !/^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/auth\/callback$/.test(redirects[0]!)
  )
    return false
  let allowed = true
  params.forEach((_, name) => {
    if (/^(?:code|.*token|client_secret|code_verifier)$/i.test(name)) allowed = false
  })
  return allowed
}

export const MAX_CODEX_CALLBACK_LENGTH = 8192

/** Take the destination only from the running CLI's validated authorization prompt. */
export function codexRedirect(page: string): string | null {
  if (!isCodexLoginLink(page)) return null
  const redirect = new URL(page).searchParams.get('redirect_uri')!
  const port = Number(URL.parse(redirect)?.port)
  return port >= 1024 && port <= 65535 ? redirect : null
}

/** Compare the literal origin and path before URL parsing can normalize them. */
export function codexCallbackUrl(page: string, input: string): string | null {
  if (input.length > MAX_CODEX_CALLBACK_LENGTH) return null
  const url = input.trim()
  const redirect = codexRedirect(page)
  if (!redirect || !url.startsWith(redirect + '?') || /[#\s\\]/.test(url)) return null
  const params = new URLSearchParams(url.slice(redirect.length + 1))
  const code = params.get('code')
  const state = params.get('state')
  if (
    !code ||
    !/^[a-zA-Z0-9._~+/=-]+$/.test(code) ||
    !state ||
    state !== new URL(page).searchParams.get('state')
  )
    return null
  // Optional OAuth metadata is never sent to the listener.
  let valid = true
  params.forEach((_, key) => {
    if (
      !['code', 'state', 'scope', 'iss', 'session_state'].includes(key) ||
      params.getAll(key).length !== 1
    )
      valid = false
  })
  return valid ? redirect + '?' + new URLSearchParams({ code, state }).toString() : null
}
