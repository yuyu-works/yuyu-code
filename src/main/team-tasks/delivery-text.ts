// What a member's report of their work must not take off this computer: where its files are, a
// credential that slipped into a log, a link that is none of the project's.

import { homedir } from 'node:os'
import { isGitHostAllowed, normalizeGitRemoteUrl } from '@shared/teams'
import type { TeamTaskDeliveryDraft, TeamTaskDeliveryProblem } from '@shared/teams'

const mixed = (value: string) => /[0-9]/.test(value) && /[A-Za-z]/.test(value)

/** The first group, when there is one, is the part that has to go. */
const credentials: ReadonlyArray<{ pattern: RegExp; check?: (value: string) => boolean }> = [
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}/g, check: mixed },
  { pattern: /\b(?:gh[opsur]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { pattern: /\bglpat-[A-Za-z0-9_-]{16,}/g },
  { pattern: /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { pattern: /\byc[a-z]_[A-Za-z0-9_-]{16,}/g },
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g },
  { pattern: /\b(?:Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/g, check: mixed },
  // The password of a link such as https://name:password@host.
  { pattern: /\b[a-z][a-z0-9+.-]{0,32}:\/\/[^\s:/@"']*:([^\s@/"']+)@/gi },
  {
    pattern:
      /\b[A-Za-z_]{0,64}(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["'`]?([A-Za-z0-9._~+/=-]{12,})/gi,
    check: mixed,
  },
]

/** A local export only warns. Stop at the first match instead of collecting ranges for a whole diff. */
export function hasDeliveryCredential(text: string) {
  for (const { pattern, check } of credentials) {
    for (const match of text.matchAll(pattern)) {
      if (!check || check(match[1] ?? match[0])) return true
    }
  }
  return false
}

/** The rest of a path. Most sentence ends and closing marks are not part of one. */
const REST = String.raw`[^\s"'\`<>|*?:;,()[\]{}\u3000-\u303f\uff00-\uffef]*`
const paths: readonly RegExp[] = [
  new RegExp(String.raw`\bfile:\/\/${REST}`, 'gi'),
  // A home or a temporary folder, wherever a path can begin. A route such as /api/home/x is none.
  new RegExp(
    String.raw`(?<![\w./~-])\/(?:Users|home|root|private|tmp|var\/folders|var\/tmp|Volumes|mnt|media)(?=\/|\b)${REST}`,
    'g',
  ),
  new RegExp(String.raw`(?<![\w./~-])~\/${REST}`, 'g'),
  new RegExp(String.raw`(?<![\w])[A-Za-z]:[\\/](?![\\/])${REST}`, 'g'),
  new RegExp(String.raw`(?<![\w\\])\\\\[\w.-]+\\${REST}`, 'g'),
]

type Found = Pick<TeamTaskDeliveryProblem, 'kind' | 'start' | 'end'>

function findIn(text: string, home: string): Found[] {
  const found: Found[] = []
  const add = (kind: Found['kind'], start: number, end: number) => {
    // One mark for each place: a path inside a key's text would only be marked twice.
    if (end > start && !found.some((f) => start < f.end && f.start < end)) {
      found.push({ kind, start, end })
    }
  }
  for (const { pattern, check } of credentials) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1] ?? match[0]
      const start = match.index + match[0].lastIndexOf(value)
      if (!check || check(value)) add('credential', start, start + value.length)
    }
  }
  for (const pattern of paths) {
    for (const match of text.matchAll(pattern)) {
      const path = match[0].replace(/[.!\\/]+$/, '')
      if (/[\\/]./.test(path)) add('local_path', match.index, match.index + path.length)
    }
  }
  for (let at = text.indexOf(home); home.length > 3 && at >= 0; at = text.indexOf(home, at + 1)) {
    add('local_path', at, at + home.length)
  }
  return found.sort((a, b) => a.start - b.start)
}

/** Only a plain page on the server that the project's repository is registered with. */
export function linkAllowed(raw: string, repositoryUrl: string | null | undefined): boolean {
  const url = URL.parse(raw)
  const host = repositoryUrl && normalizeGitRemoteUrl(repositoryUrl)?.host
  return (
    !!url &&
    !!host &&
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password &&
    !url.search &&
    isGitHostAllowed(url.hostname, [host])
  )
}

export function deliveryProblems(
  draft: TeamTaskDeliveryDraft,
  repositoryUrl: string | null | undefined,
  home = homedir(),
): TeamTaskDeliveryProblem[] {
  const problems: TeamTaskDeliveryProblem[] = []
  for (const field of ['summary', 'tests', 'unfinished'] as const) {
    for (const found of findIn(draft[field] ?? '', home)) problems.push({ field, ...found })
  }
  for (const [index, { pullRequestUrl }] of (draft.repositories ?? []).entries()) {
    if (!pullRequestUrl) continue
    const at = { field: 'repositories', index, start: 0, end: pullRequestUrl.length } as const
    if (!linkAllowed(pullRequestUrl, repositoryUrl)) problems.push({ ...at, kind: 'link' })
  }
  return problems
}
