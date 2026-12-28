// Pure author avatar URL resolution, initials extraction, semantic palette selection,
// and bounded client-side avatar loading. Viewing history never submits commit IDs to a forge.

import { useCallback } from 'react'
import { authors, loadAuthorImage, useAvatar, type Picture } from '@renderer/lib/use-avatar'
import { sha256 } from '@noble/hashes/sha2.js'

export type CommitAuthorAvatarKind = 'github-id' | 'github-username' | 'gravatar' | 'none'

export interface CommitAuthorAvatarSource {
  /** Normalized key used to deduplicate avatar loads across commits. */
  cacheKey: string
  /** Resolved remote avatar URL (GitHub noreply or Gravatar with d=404), or null when none. */
  url: string | null
  kind: CommitAuthorAvatarKind
}

export interface AuthorAvatarPalette {
  id: 'fox' | 'slate' | 'sage' | 'indigo' | 'amber' | 'rose' | 'cyan' | 'plum'
  backgroundColor: string
  color: string
}

export interface UseCommitAuthorAvatarOptions {
  /** Repository and commit context from the history row. */
  projectPath?: string
  /** Commit OID on which this author/co-author appears. */
  commitOid?: string
  /** False when the commit is known to exist only locally (skips redundant GitHub lookup). */
  onRemote?: boolean
  /** True when the repository has a GitHub remote. */
  isGitHubRepo?: boolean
  /** False for off-screen overscan rows so network lookups only fire for rows in view. */
  active?: boolean
}

// Reuses Kettu's eight curated semantic two-tone avatar palettes from tokens.css
// (defined for light, paper, and dark themes with accessible contrast).
const AUTHOR_PALETTES: readonly AuthorAvatarPalette[] = [
  { id: 'fox', backgroundColor: 'var(--bot-avatar-fox-bg)', color: 'var(--bot-avatar-fox-fg)' },
  {
    id: 'slate',
    backgroundColor: 'var(--bot-avatar-slate-bg)',
    color: 'var(--bot-avatar-slate-fg)',
  },
  { id: 'sage', backgroundColor: 'var(--bot-avatar-sage-bg)', color: 'var(--bot-avatar-sage-fg)' },
  {
    id: 'indigo',
    backgroundColor: 'var(--bot-avatar-indigo-bg)',
    color: 'var(--bot-avatar-indigo-fg)',
  },
  {
    id: 'amber',
    backgroundColor: 'var(--bot-avatar-amber-bg)',
    color: 'var(--bot-avatar-amber-fg)',
  },
  { id: 'rose', backgroundColor: 'var(--bot-avatar-rose-bg)', color: 'var(--bot-avatar-rose-fg)' },
  { id: 'cyan', backgroundColor: 'var(--bot-avatar-cyan-bg)', color: 'var(--bot-avatar-cyan-fg)' },
  { id: 'plum', backgroundColor: 'var(--bot-avatar-plum-bg)', color: 'var(--bot-avatar-plum-fg)' },
] as const

const GITHUB_NOREPLY_DOMAIN = '@users.noreply.github.com'
const GITHUB_NOREPLY_ID_RE = /^([1-9]\d*)\+[^@\s]+@users\.noreply\.github\.com$/
const GITHUB_NOREPLY_USER_RE =
  /^([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)@users\.noreply\.github\.com$/
const STANDARD_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const LEADING_NON_ALNUM_RE = /^[^\p{L}\p{N}]+/u
const BOT_SUFFIX_RE = /\[bot\]$/i

const MAX_RESOLVED_CACHE = 500
const textEncoder = new TextEncoder()
const resolvedSourceCache = new Map<string, CommitAuthorAvatarSource>()

function sha256Hex(input: string): string {
  const bytes = sha256(textEncoder.encode(input))
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

function cacheResolvedSource(
  email: string,
  source: CommitAuthorAvatarSource,
): CommitAuthorAvatarSource {
  resolvedSourceCache.set(email, source)
  if (resolvedSourceCache.size > MAX_RESOLVED_CACHE) {
    const oldest = resolvedSourceCache.keys().next().value
    if (oldest !== undefined) resolvedSourceCache.delete(oldest)
  }
  return source
}

/**
 * Resolves a commit author email into a deterministic GitHub noreply or Gravatar (d=404) avatar
 * source. Memoized across calls so scrolling long commit lists never recomputes hashes.
 */
export function resolveCommitAuthorAvatar(
  email: string | null | undefined,
): CommitAuthorAvatarSource {
  const normalized = (email ?? '').trim().toLowerCase()
  if (!normalized) return { cacheKey: '', url: null, kind: 'none' }

  const cached = resolvedSourceCache.get(normalized)
  if (cached) return cached

  if (normalized.endsWith(GITHUB_NOREPLY_DOMAIN)) {
    const idMatch = GITHUB_NOREPLY_ID_RE.exec(normalized)
    if (idMatch) {
      const url = `https://avatars.githubusercontent.com/u/${idMatch[1]}?s=40`
      return cacheResolvedSource(normalized, { cacheKey: url, url, kind: 'github-id' })
    }
    const userMatch = GITHUB_NOREPLY_USER_RE.exec(normalized)
    if (userMatch) {
      const url = `https://github.com/${userMatch[1]}.png?size=40`
      return cacheResolvedSource(normalized, { cacheKey: url, url, kind: 'github-username' })
    }
    // Do not send malformed GitHub noreply addresses to Gravatar.
    return cacheResolvedSource(normalized, { cacheKey: '', url: null, kind: 'none' })
  }

  if (STANDARD_EMAIL_RE.test(normalized)) {
    const hash = sha256Hex(normalized)
    const url = `https://www.gravatar.com/avatar/${hash}?s=40&d=404`
    return cacheResolvedSource(normalized, { cacheKey: url, url, kind: 'gravatar' })
  }

  return cacheResolvedSource(normalized, { cacheKey: '', url: null, kind: 'none' })
}

/** Convenience helper returning only the resolved avatar URL or null. */
export function resolveCommitAuthorAvatarUrl(email: string | null | undefined): string | null {
  return resolveCommitAuthorAvatar(email).url
}

function cleanDisplaySeed(name: string | null | undefined, email?: string | null): string {
  const trimmedName = (name ?? '').trim().replace(BOT_SUFFIX_RE, '').trim()
  if (trimmedName) return trimmedName

  const trimmedEmail = (email ?? '').trim()
  if (!trimmedEmail) return ''
  const at = trimmedEmail.indexOf('@')
  const local = at >= 0 ? trimmedEmail.slice(0, at) : trimmedEmail
  const plusMatch = /^\d+\+(.+)$/.exec(local)
  const raw = plusMatch ? plusMatch[1]! : local
  return raw.replace(BOT_SUFFIX_RE, '').trim()
}

function firstAlnumChar(segment: string): string {
  const stripped = segment.replace(LEADING_NON_ALNUM_RE, '')
  const chars = Array.from(stripped)
  return chars[0] ?? ''
}

/**
 * Extracts crisp 1-2 character initials for a commit author badge:
 * - CJK scripts (Han/Hiragana/Katakana/Hangul): single leading character for legibility at 18-20 px
 * - Multi-word or delimited ASCII names: first + last word initials uppercased
 * - Single-word names: single uppercased initial
 * - Empty name: falls back to email local part, then '?'
 */
export function extractAuthorInitials(
  name: string | null | undefined,
  email?: string | null,
): string {
  const seed = cleanDisplaySeed(name, email)
  if (!seed) return '?'

  const spaceParts = seed.split(/\s+/).map(firstAlnumChar).filter(Boolean)
  const leading = spaceParts[0] ?? Array.from(seed)[0] ?? ''
  if (!leading) return '?'

  if (CJK_CHAR_RE.test(leading)) {
    return leading
  }

  if (spaceParts.length >= 2) {
    return (leading + spaceParts[spaceParts.length - 1]!).toUpperCase()
  }

  // Handle delimited handles such as "john.doe", "mary-jane", or "ada_lovelace".
  const delimitedParts = seed
    .split(/[._-]+/)
    .map(firstAlnumChar)
    .filter(Boolean)
  if (delimitedParts.length >= 2 && !CJK_CHAR_RE.test(delimitedParts[0]!)) {
    return (delimitedParts[0]! + delimitedParts[delimitedParts.length - 1]!).toUpperCase()
  }

  return leading.toUpperCase()
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Picks a deterministic semantic avatar palette based on author email (or name fallback). */
export function pickAuthorPalette(
  name: string | null | undefined,
  email?: string | null,
): AuthorAvatarPalette {
  const key = (email ?? '').trim().toLowerCase() || (name ?? '').trim().toLowerCase()
  if (!key) return AUTHOR_PALETTES[1]! // slate
  return AUTHOR_PALETTES[fnv1a32(key) % AUTHOR_PALETTES.length]!
}

export function useCommitAuthorAvatar(
  email: string | null | undefined,
  options?: UseCommitAuthorAvatarOptions,
): Picture {
  const { url } = resolveCommitAuthorAvatar(email)
  const load = useCallback(async () => (url ? loadAuthorImage(url) : null), [url])
  return useAvatar(authors, options?.active === false ? null : url, load)
}
