export interface GithubSource {
  owner: string
  repo: string
  ref: string | null // null for the default branch
  path: string // '' for the whole repository
}

const NAME = /^[A-Za-z0-9_.-]+$/

/**
 * `https://github.com/<owner>/<repo>`, optionally `/tree/<ref>/<path>`, as a source; null for
 * anything else. A ref with a slash in it cannot be told from the path, so the first part is the ref.
 */
export function githubSource(text: string): GithubSource | null {
  const url = URL.parse(text.trim())
  if (!url || url.protocol !== 'https:' || url.hostname !== 'github.com') return null
  if (url.username || url.password || url.port) return null
  const parts = url.pathname.split('/').filter((part) => part !== '')
  let decoded: string[]
  try {
    decoded = parts.map((part) => decodeURIComponent(part))
  } catch {
    return null
  }
  const [owner, rawRepo, kind, ref, ...rest] = decoded
  const repo = rawRepo?.replace(/\.git$/, '')
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') {
    return null
  }
  if (kind === undefined) return { owner, repo, ref: null, path: '' }
  if ((kind !== 'tree' && kind !== 'blob') || !ref || !/^[A-Za-z0-9_.\-/]+$/.test(ref)) return null
  const path = rest.join('/')
  if (rest.some((part) => part === '..' || part === '.' || part.includes('\\'))) return null
  // A link to the SKILL.md itself names its folder.
  return { owner, repo, ref, path: kind === 'blob' ? rest.slice(0, -1).join('/') : path }
}

/** Ref queried when a GitHub URL does not name a branch, tag or commit. */
export const DEFAULT_GITHUB_REF = 'HEAD'

/** Canonical GitHub URL preserving any explicit ref and resolved subfolder for future updates. */
export function githubOriginUrl(source: GithubSource, folder: string = source.path): string {
  const base = `https://github.com/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`
  const cleanFolder = folder
    .split('/')
    .filter((part) => part !== '')
    .map(encodeURIComponent)
    .join('/')
  if (!source.ref && !cleanFolder) return base
  const ref = encodeURIComponent(source.ref ?? DEFAULT_GITHUB_REF)
  return cleanFolder ? `${base}/tree/${ref}/${cleanFolder}` : `${base}/tree/${ref}`
}
