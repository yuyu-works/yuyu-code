import { githubOriginUrl, githubSource, type GithubSource } from './github-source'
import { sanitizeUrlSecrets } from './left-out-values'
import type { PluginSource } from './plugins'

// A Git ref and a path in its tree are both case-sensitive.
export function githubPluginLocation(source: GithubSource): GithubSource {
  return { ...source, owner: source.owner.toLowerCase(), repo: source.repo.toLowerCase() }
}

/** Preserve the case of the ref and folder when downloading from GitHub. */
export function syncedGithubSource(url: string): string {
  const clean = sanitizeUrlSecrets(url).url
  const github = githubSource(clean)
  return github ? githubOriginUrl(githubPluginLocation(github)) : clean
}

/** Keep the URL form so older clients can still identify a removal. */
export function canonicalPluginId(id: string): string {
  if (!id.startsWith('github:')) return id
  const github = githubSource(id.slice('github:'.length))
  if (!github) return id
  return `github:${githubOriginUrl(githubPluginLocation(github))}`
}

export function stablePluginSyncId(source: PluginSource): string | null {
  if (source.kind === 'local') return null
  if (source.kind === 'kettu') return `kettu:${source.id}`
  return canonicalPluginId(`github:${sanitizeUrlSecrets(source.url).url}`)
}
