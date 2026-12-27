import {
  isSensitiveFieldName,
  isSensitiveProviderHeader,
  LEFT_OUT,
  providerHeaderTokens,
  providerUrlSecrets,
} from '../left-out-values'
import type { ProviderStatus, ProviderTestInput } from '../providers'

/** Dots for a kept secret, with the end of one long enough that it helps nobody guess the rest. */
export function maskedSecret(value: string, showsEnd = true): string {
  if (!value) return ''
  return `••••${showsEnd && /^\S{16,}$/.test(value) ? value.slice(-4) : ''}`
}

const KEYS =
  /\b(?:sk-|(?:[spr]k_|gsk_|hf_|npm_)(?=[A-Za-z0-9_.-]{0,60}\d)|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|AIza|AKIA|ASIA|eyJ)[A-Za-z0-9_.-]{10,}/g
// The first group stays: looked behind for instead, a long run of blanks takes minutes.
const SECRETS: readonly RegExp[] = [
  /()-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[^]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g,
  // An unknown scheme can look like a bare key. Hide both words in that case.
  /(authorization["'`]?\s{0,9}[=:]\s*["'`]?)(?!(?:bearer|basic|token)\s)[a-z0-9!#$%&'*+.^_`|~-]+\s+[^\s"'`]+/gi,
  /(authorization["'`]?\s{0,9}[=:]\s*["'`]?(?:(?:bearer|basic|token)\s+)?)[^\s"'`]+/gi,
  // What follows a scheme, unless it is an ordinary word.
  /(\b(?:bearer|basic)\s{1,9})(?=\S*\d|\S{20})[^\s"'`]{8,}/gi,
  /((?:(?:^|[^a-z0-9_-])--?[a-z_-]{0,40}(?:key|token|secret|password|passwd)|\bx-api-key)\s{1,9}["'`]?)[^\s"'`]{8,}/gi,
  /(:\/\/[^\s/@:]*:)[^\s/]+(?=@)/g,
  /((?:[?&]key|(?:api|access|private|secret)key|[_-]key|token|secret|passw(?:or)?d|passphrase|credential)["'`]?\s{0,9}[=:]\s{0,9}["'`]?)(?!(?:await|undefined|null|true|false|none)(?:[\s"'`,;&)}\]]|$))[^\s"'`,;&)}\]=][^\s"'`,;&)}\]]*/gi,
]

/** A text of the user's without the keys in it. */
export function withoutKeys(text: string): string {
  return SECRETS.reduce(
    (rest, pattern) =>
      rest.replace(pattern, (found: string, kept: string) =>
        found.startsWith('••••', kept.length) ? found : `${kept}••••`,
      ),
    text.replace(KEYS, (key) => maskedSecret(key)),
  )
}

export type ProviderFields = Pick<
  ProviderTestInput,
  'headers' | 'endpoints' | 'baseUrl' | 'balanceSpec' | 'quotaSpec'
> & {
  status?: ProviderStatus
}

function collectHeaders(
  secrets: Set<string>,
  headers: ProviderFields['headers'],
  forName: boolean,
): void {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (typeof value !== 'string' || !isSensitiveProviderHeader(name, value)) continue
    // An ordinary short header like X-Channel: 1 would corrupt every HTTP 401 message.
    const credential =
      isSensitiveFieldName(name) ||
      /(?:key|token|secret|authentication|protection-bypass)$/i.test(name)
    if (forName || value.length >= 8 || credential) secrets.add(value)
    for (const token of providerHeaderTokens(value)) secrets.add(token)
  }
}

export function providerSecrets(provider: ProviderFields, forName = false): Set<string> {
  const secrets = new Set<string>()
  collectHeaders(secrets, provider.headers, forName)
  const urls = [
    provider.baseUrl,
    provider.balanceSpec?.url,
    provider.quotaSpec?.url,
    ...Object.values(provider.endpoints ?? {}),
    ...Object.values(provider.status?.protocols ?? {}).map((result) => result?.url),
  ]
  for (const url of urls) {
    if (!url || typeof url !== 'string') continue
    for (const secret of providerUrlSecrets(url, forName)) secrets.add(secret)
  }
  secrets.delete('')
  return secrets
}

/** A name can contain an opaque key that no pattern recognizes. Check both sides of a
 * conflict, including a key stored separately and credentials held after an address change. */
export function providerNameMask(...sources: unknown[]): (name: string) => string {
  const secrets = new Set<string>()
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue
    const provider = source as ProviderFields & {
      apiKey?: unknown
      held?: {
        headers?: { values?: ProviderFields['headers'] } | { values?: ProviderFields['headers'] }[]
      }
    }
    if (typeof provider.apiKey === 'string') secrets.add(provider.apiKey)
    for (const secret of providerSecrets(provider, true)) secrets.add(secret)
    const held = provider.held?.headers
    for (const set of Array.isArray(held) ? held : [held])
      collectHeaders(secrets, set?.values, true)
  }
  secrets.delete('')
  secrets.delete(LEFT_OUT)
  const values = [...secrets]
    .filter((value) => !/^•+$/.test(value))
    .sort((a, b) => b.length - a.length)
  return (name) => {
    for (const value of values) {
      name = name.replaceAll(value, () => maskedSecret(value))
    }
    return withoutKeys(name)
  }
}
