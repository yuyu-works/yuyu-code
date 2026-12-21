// Egress guard for private/self-hosted instances: guarantees zero requests to official
// Yuyu Code / Kettu domains or public internet fallbacks (GitHub, Gravatar, Google favicons,
// official updates, marketplace, relay, push, or telemetry) while a private instance is active.

import { isYuyuServiceUrl } from '../yuyu-hosts'

const PUBLIC_FALLBACK_DOMAINS: readonly string[] = [
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'avatars.githubusercontent.com',
  'objects.githubusercontent.com',
  'gravatar.com',
  'googleusercontent.com',
  'google.com',
]

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '[::1]' || lower === '::1'
}

export class InstanceEgressBlockedError extends Error {
  constructor(
    readonly blockedUrl: string,
    readonly reason: 'official-domain' | 'public-fallback' | 'non-instance-origin',
  ) {
    super(`Blocked outbound request in private instance mode: ${reason}`)
    this.name = 'InstanceEgressBlockedError'
  }
}

export interface EgressGuardState {
  /** True when public egress is allowed (official/hosted mode without internal-only lock). */
  allowPublicEgress: boolean
  /** The sole trusted company instance origin allowed when `allowPublicEgress` is false. */
  allowedInstanceOrigin: string | null
  /** Optional extra official/dev origins to treat as official service origins. */
  officialOrigins?: readonly string[]
  /** Optional extra browser-only origins (e.g., active instance's configured OIDC issuer) allowed for `openExternal`. */
  allowedExternalOrigins?: readonly string[]
}

/**
 * Checks whether `url` targets an official Yuyu/Kettu domain or a well-known public fallback
 * domain (GitHub, Gravatar, Google avatars/favicons).
 */
export function isOfficialOrPublicFallbackUrl(
  url: string,
  officialOrigins: readonly string[] = [],
): 'official-domain' | 'public-fallback' | null {
  if (isYuyuServiceUrl(url, officialOrigins)) return 'official-domain'
  const parsed = URL.parse(url)
  if (!parsed) return null
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase()
  if (PUBLIC_FALLBACK_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return 'public-fallback'
  }
  return null
}

/**
 * Evaluates whether an outbound HTTP(S) request to `url` is allowed under `state`.
 * When `allowPublicEgress` is false (private / internal instance):
 * - Any official Yuyu/Kettu domain is blocked.
 * - Any public fallback domain is blocked.
 * - Only the active trusted company instance origin (and loopback callbacks) are permitted.
 */
export function checkInstanceEgress(
  url: string,
  state: EgressGuardState,
): { allowed: true } | { allowed: false; reason: InstanceEgressBlockedError['reason'] } {
  if (state.allowPublicEgress) return { allowed: true }

  const parsed = URL.parse(url)
  if (!parsed) return { allowed: false, reason: 'non-instance-origin' }

  const officialOrFallback = isOfficialOrPublicFallbackUrl(url, state.officialOrigins)
  if (officialOrFallback) {
    // Allow explicit local test loopback override only when it matches the active instance origin.
    if (
      state.allowedInstanceOrigin &&
      parsed.origin === state.allowedInstanceOrigin &&
      isLoopbackHost(parsed.hostname)
    ) {
      return { allowed: true }
    }
    return { allowed: false, reason: officialOrFallback }
  }

  if (state.allowedInstanceOrigin && parsed.origin === state.allowedInstanceOrigin) {
    return { allowed: true }
  }

  if (isLoopbackHost(parsed.hostname)) {
    return { allowed: true }
  }

  return { allowed: false, reason: 'non-instance-origin' }
}

/**
 * Evaluates whether opening an external `http(s):` URL in the system browser is allowed under
 * `state`. When `allowPublicEgress` is false, blocks public internet and official URLs and permits
 * only the active company server origin, loopback callbacks, and its configured OIDC sign-in origin.
 */
export function isExternalLinkAllowed(url: string, state: EgressGuardState): boolean {
  const parsed = URL.parse(url)
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return false
  if (state.allowPublicEgress) return true
  if (checkInstanceEgress(url, state).allowed) return true
  if (state.allowedExternalOrigins?.includes(parsed.origin)) return true
  return false
}

/**
 * Wraps a `fetch` function so private instances fail closed before opening any socket or DNS
 * lookup to official domains or public fallback services.
 */
export function createInstanceEgressFetch(
  inner: (url: string, init: RequestInit) => Promise<Response>,
  readState: () => EgressGuardState,
): (url: string, init?: RequestInit) => Promise<Response> {
  return (url: string, init?: RequestInit) => {
    const decision = checkInstanceEgress(url, readState())
    if (!decision.allowed) {
      return Promise.reject(new InstanceEgressBlockedError(url, decision.reason))
    }
    return inner(url, init ?? {})
  }
}
