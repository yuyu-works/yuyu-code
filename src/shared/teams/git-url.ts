// Canonical Git repository URL normalization, allowed-host enforcement, and fork comparison.

import type { GitHostType } from './types'

export interface NormalizedGitRemote {
  /** Credential-free, query-free, fragment-free HTTPS URL (`https://host[:port]/ns/repo`). */
  canonicalUrl: string
  host: string
  namespace: string
  repoName: string
  hostType: GitHostType
}

const SCP_REMOTE_RE = /^(?:[^@\s/:]+@)?([A-Za-z0-9.-]+):([^?\s#]+)$/

function detectHostType(host: string): GitHostType {
  const lower = host.toLowerCase()
  if (lower === 'github.com' || lower.endsWith('.github.com')) return 'github'
  if (lower === 'gitlab.com' || lower.endsWith('.gitlab.com')) return 'gitlab'
  if (lower === 'gitea.com' || lower.endsWith('.gitea.com') || lower.includes('gitea')) {
    return 'gitea'
  }
  return 'custom'
}

function splitNamespaceAndRepo(rawPath: string): {
  cleanPath: string
  namespace: string
  repoName: string
} | null {
  const trimmed = rawPath
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
  if (!trimmed || trimmed.includes('..') || /[?#@\s\\]/.test(trimmed)) return null
  const segments = trimmed.split('/').filter(Boolean)
  if (segments.length < 2) return null
  const repoName = segments[segments.length - 1]!
  const namespace = segments.slice(0, -1).join('/')
  return { cleanPath: segments.join('/'), namespace, repoName }
}

/**
 * Normalizes an HTTPS, SSH, or SCP-style Git remote URL into a canonical HTTPS locator without
 * credentials, query parameters, fragments, or `.git` suffix. Rejects local paths and plaintext HTTP.
 */
export function normalizeGitRemoteUrl(raw: string): NormalizedGitRemote | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 1024 || /\s/.test(trimmed)) return null

  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)) {
    const parsed = URL.parse(trimmed)
    if (!parsed || !parsed.hostname) return null
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') return null
    const host = parsed.hostname.toLowerCase()
    const port =
      parsed.port &&
      !(
        (parsed.protocol === 'https:' && parsed.port === '443') ||
        (parsed.protocol === 'ssh:' && parsed.port === '22')
      )
        ? `:${parsed.port}`
        : ''
    const parts = splitNamespaceAndRepo(parsed.pathname)
    if (!parts) return null
    const canonicalUrl = `https://${host}${port}/${parts.cleanPath}`
    if (/[?#@]/.test(canonicalUrl) || canonicalUrl.length > 1024) return null
    return {
      canonicalUrl,
      host,
      namespace: parts.namespace,
      repoName: parts.repoName,
      hostType: detectHostType(host),
    }
  }

  // SCP syntax: `git@host:namespace/repo.git`
  if (trimmed.startsWith('/') || trimmed.startsWith('.') || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return null
  }
  const scp = SCP_REMOTE_RE.exec(trimmed)
  if (!scp) return null
  const host = scp[1]!.toLowerCase()
  const parts = splitNamespaceAndRepo(scp[2]!)
  if (!parts) return null
  const canonicalUrl = `https://${host}/${parts.cleanPath}`
  if (/[?#@]/.test(canonicalUrl) || canonicalUrl.length > 1024) return null
  return {
    canonicalUrl,
    host,
    namespace: parts.namespace,
    repoName: parts.repoName,
    hostType: detectHostType(host),
  }
}

/** The host that an entry of `allowedGitHosts` names, by itself or in an address. */
export function gitHostOf(entry: string): string | null {
  const host = entry
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
  return host || null
}

/**
 * Checks whether a repository host is permitted by the instance's `allowedGitHosts` allowlist.
 * Without a list every host is, and with an empty one none.
 */
export function isGitHostAllowed(
  host: string,
  allowedGitHosts?: readonly string[] | null,
): boolean {
  if (!allowedGitHosts) return true
  const normalized = host.trim().toLowerCase()
  return allowedGitHosts.some((entry) => gitHostOf(entry) === normalized)
}

export type GitRemoteComparison = 'match' | 'fork' | 'host-disallowed' | 'mismatch'

/**
 * Compares a local repository remote URL (and optional immutable repository ID) against a
 * project's signed repository locator, explicitly distinguishing same-name forks and disallowed hosts.
 */
export function compareGitRemoteToLocator(
  localRemoteUrl: string,
  locator: { canonicalUrl: string; immutableRepoId?: string },
  options?: {
    allowedGitHosts?: readonly string[] | null
    localImmutableRepoId?: string | null
  },
): GitRemoteComparison {
  const local = normalizeGitRemoteUrl(localRemoteUrl)
  const expected = normalizeGitRemoteUrl(locator.canonicalUrl)
  if (!local || !expected) return 'mismatch'

  if (!isGitHostAllowed(local.host, options?.allowedGitHosts)) {
    return 'host-disallowed'
  }

  // When both sides provide an immutable hosting repository ID, it is authoritative.
  if (locator.immutableRepoId && options?.localImmutableRepoId) {
    if (locator.immutableRepoId === options.localImmutableRepoId) return 'match'
    return local.repoName.toLowerCase() === expected.repoName.toLowerCase() ? 'fork' : 'mismatch'
  }

  if (local.canonicalUrl.toLowerCase() === expected.canonicalUrl.toLowerCase()) {
    return 'match'
  }

  // Same host and repository leaf name under a different namespace indicates a same-name fork.
  if (
    local.host === expected.host &&
    local.repoName.toLowerCase() === expected.repoName.toLowerCase() &&
    local.namespace.toLowerCase() !== expected.namespace.toLowerCase()
  ) {
    return 'fork'
  }

  return 'mismatch'
}
