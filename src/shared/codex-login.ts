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
