// Resolves and fetches the local Git repositories of a Bot work session before merge checks.

import type { Project } from '@shared/agent-host'
import type { Platform } from '@shared/platform'
import { pathKey, samePath } from '../paths'

export interface FetchTarget {
  path: string
  key: string
}

export interface ResolveFetchTargetsInput {
  projectPath: string
  /** Source repository roots recorded on the session's worktree, if any. */
  worktreeRepositories?: readonly string[] | null
  /** Registered project entry matching `projectPath`, if known. */
  project?: Pick<Project, 'repositories'> | null
  platform: Platform
}

export interface FetchRepositoriesOnceOptions extends ResolveFetchTargetsInput {
  fetched?: Set<string>
  fetch: (repoPath: string) => Promise<unknown>
  disposed?: () => boolean
  log?: (level: 'info' | 'warn', message: string) => void
}

function dedupe(paths: readonly string[], platform: Platform): FetchTarget[] {
  const out: FetchTarget[] = []
  const seen = new Set<string>()
  for (const repo of paths) {
    if (!repo) continue
    const key = pathKey(repo, platform)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ path: repo, key })
  }
  return out
}

/**
 * Resolves the local Git repositories to fetch before checking whether a Bot worktree was merged:
 * 1. Source repositories recorded on the session's worktree;
 * 2. Otherwise the non-missing Git repositories registered on the project;
 * 3. Otherwise `projectPath` itself (preserving single-repository behavior unchanged).
 */
export function resolveFetchTargets({
  projectPath,
  worktreeRepositories,
  project,
  platform,
}: ResolveFetchTargetsInput): FetchTarget[] {
  if (!projectPath) return []
  const fallback: FetchTarget[] = [{ path: projectPath, key: pathKey(projectPath, platform) }]

  const fromWorktree = dedupe(worktreeRepositories ?? [], platform)
  if (fromWorktree.length > 0) {
    return fromWorktree.length === 1 && samePath(fromWorktree[0]!.path, projectPath, platform)
      ? fallback
      : fromWorktree
  }

  const fromProject = dedupe(
    (project?.repositories ?? [])
      .filter((repo) => repo.git && repo.missing !== true)
      .map((repo) => repo.path),
    platform,
  )
  if (fromProject.length > 0) {
    return fromProject.length === 1 && samePath(fromProject[0]!.path, projectPath, platform)
      ? fallback
      : fromProject
  }

  return fallback
}

/** Fetches each resolved repository at most once per `fetched` set, logging per-repo errors. */
export async function fetchRepositoriesOnce(options: FetchRepositoriesOnceOptions): Promise<void> {
  const { fetch, disposed, log } = options
  if (disposed?.() || !options.projectPath) return
  const targets = resolveFetchTargets(options)
  const fetched = options.fetched ?? new Set<string>()
  for (const target of targets) {
    if (disposed?.()) return
    if (fetched.has(target.key)) continue
    fetched.add(target.key)
    await fetch(target.path).catch((error: unknown) => {
      log?.(
        'info',
        `Could not fetch ${target.path} before looking for merged work: ${String(error)}`,
      )
    })
  }
}
