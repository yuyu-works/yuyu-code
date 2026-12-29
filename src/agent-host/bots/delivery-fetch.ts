// Resolves and validates local repository paths to fetch before inspecting Bot worktrees.

import { lstat as fsLstat, realpath as fsRealpath } from 'node:fs/promises'
import path from 'node:path'
import type { Project } from '@shared/agent-host'
import type { Platform } from '@shared/platform'
import { canonicalizePath, isAbsolutePath, isInside, pathKey, samePath } from '../paths'
import { resolveRequestedRepositories } from '../worktrees/task-folder'

export interface FetchTarget {
  path: string
  key: string
}

export interface ResolveFetchTargetsInput {
  projectPath: string
  /** Explicit `repositories` recorded on the Bot dispatch request, if any. */
  requestedRepositories?: readonly string[]
  /** Source repository roots recorded on the session's worktree, if any. */
  worktreeRepositories?: readonly string[] | null
  /** Registered project entry matching `projectPath`, if known. */
  project?: Pick<Project, 'path' | 'folders' | 'missingFolders' | 'repositories'> | null
  platform: Platform
  /** Overridable for tests; defaults to `fs.realpath` on native platforms. */
  realpath?: (value: string) => Promise<string>
  /** Overridable for tests; defaults to `fs.lstat` on native platforms. */
  lstat?: (value: string) => Promise<{ isSymbolicLink(): boolean }>
  /** Optional logger for skipped or invalid repository paths. */
  log?: (level: 'info' | 'warn', message: string) => void
}

function pathApi(platform: Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

function isContainedIn(target: string, roots: readonly string[], platform: Platform): boolean {
  return roots.some((root) => samePath(target, root, platform) || isInside(target, root, platform))
}

function dedupeTargets(targets: readonly FetchTarget[]): FetchTarget[] {
  const out: FetchTarget[] = []
  const seen = new Set<string>()
  for (const target of targets) {
    if (seen.has(target.key)) continue
    seen.add(target.key)
    out.push(target)
  }
  return out
}

/**
 * Resolves the local Git repositories that should be fetched before checking whether a Bot work
 * request's changes were merged:
 * 1. Explicit `requestedRepositories` from the dispatch record, when present;
 * 2. Otherwise the source repositories recorded on the session's worktree;
 * 3. Otherwise the non-missing Git repositories registered on the project;
 * 4. Otherwise `projectPath` itself (preserving single-repository behavior unchanged).
 *
 * Every candidate is normalized for platform case, separators and symlinks, and must remain
 * inside `projectPath` (or an associated non-missing folder of the matched project).
 */
export async function resolveFetchTargets(input: ResolveFetchTargetsInput): Promise<FetchTarget[]> {
  const { projectPath, requestedRepositories, worktreeRepositories, project, platform, log } = input
  if (!projectPath || !isAbsolutePath(projectPath, platform)) return []

  const p = pathApi(platform)
  const useFs =
    input.realpath !== undefined || input.lstat !== undefined || platform === process.platform
  const realpathFn = input.realpath ?? fsRealpath
  const lstatFn = input.lstat ?? (input.realpath ? undefined : fsLstat)

  const canonicalizeExisting = async (value: string): Promise<string | null> => {
    if (!useFs) return null
    try {
      return await canonicalizePath(value, platform, realpathFn)
    } catch {
      return null
    }
  }

  // Resolves existing targets to their real path; for missing targets, rejects broken symlinks
  // and resolves the nearest existing ancestor so intermediate escaping symlinks are still caught.
  const resolveRealOrNearest = async (target: string): Promise<string | null> => {
    const resolved = p.resolve(target)
    if (!useFs) return resolved
    const direct = await canonicalizeExisting(resolved)
    if (direct !== null) return direct
    if (lstatFn) {
      const info = await lstatFn(resolved).catch(() => null)
      if (info?.isSymbolicLink()) return null
    }
    const tail: string[] = []
    let current = resolved
    for (;;) {
      const parent = p.dirname(current)
      if (parent === current) return resolved
      tail.push(p.basename(current))
      current = parent
      if (lstatFn) {
        const info = await lstatFn(current).catch(() => null)
        if (info?.isSymbolicLink()) {
          const linked = await canonicalizeExisting(current)
          if (linked === null) return null
          return p.join(linked, ...tail.reverse())
        }
      }
      const ancestor = await canonicalizeExisting(current)
      if (ancestor !== null) return p.join(ancestor, ...tail.reverse())
    }
  }

  const resolvedProjectPath = p.resolve(projectPath)
  const canonicalProjectRoot =
    (await resolveRealOrNearest(resolvedProjectPath)) ?? resolvedProjectPath

  const matchedProject =
    project &&
    isAbsolutePath(project.path, platform) &&
    (samePath(project.path, resolvedProjectPath, platform) ||
      samePath(
        (await resolveRealOrNearest(project.path)) ?? project.path,
        canonicalProjectRoot,
        platform,
      ))
      ? project
      : null

  const rawRoots: string[] = [resolvedProjectPath]
  if (matchedProject) {
    const missing = new Set(
      (matchedProject.missingFolders ?? []).map((item) => pathKey(item, platform)),
    )
    rawRoots.push(p.resolve(matchedProject.path))
    for (const folder of matchedProject.folders ?? []) {
      if (isAbsolutePath(folder, platform) && !missing.has(pathKey(folder, platform))) {
        rawRoots.push(p.resolve(folder))
      }
    }
  }

  const canonicalRoots: string[] = []
  const seenRoots = new Set<string>()
  for (const root of rawRoots) {
    const canonical = (await resolveRealOrNearest(root)) ?? root
    const key = pathKey(canonical, platform)
    if (seenRoots.has(key)) continue
    seenRoots.add(key)
    canonicalRoots.push(canonical)
  }

  const admitAbsolute = async (candidate: string): Promise<FetchTarget | null> => {
    if (!isAbsolutePath(candidate, platform)) return null
    const canonical = await resolveRealOrNearest(candidate)
    if (canonical === null || !isContainedIn(canonical, canonicalRoots, platform)) return null
    return { path: canonical, key: pathKey(canonical, platform) }
  }

  const singleProjectTarget = (): FetchTarget[] => [
    { path: projectPath, key: pathKey(canonicalProjectRoot, platform) },
  ]

  const registeredTargets: FetchTarget[] = []
  for (const repo of matchedProject?.repositories ?? []) {
    if (!repo.git || repo.missing === true) continue
    const admitted = await admitAbsolute(repo.path)
    if (admitted) registeredTargets.push(admitted)
  }
  const validRegistered = dedupeTargets(registeredTargets)

  const hasWorktreeRepos = Boolean(worktreeRepositories && worktreeRepositories.length > 0)
  const worktreeTargets: FetchTarget[] = []
  if (hasWorktreeRepos) {
    for (const repo of worktreeRepositories!) {
      const admitted = await admitAbsolute(repo)
      if (admitted) {
        worktreeTargets.push(admitted)
      } else {
        log?.('warn', `Skipped worktree repository outside ${projectPath}: ${repo}`)
      }
    }
  }
  const validWorktree = dedupeTargets(worktreeTargets)

  // Priority 1: explicit repositories recorded on the dispatch request.
  if (requestedRepositories && requestedRepositories.length > 0) {
    const knownAvailable = dedupeTargets([...validWorktree, ...validRegistered]).map(
      (target) => target.path,
    )
    const requestedTargets: FetchTarget[] = []
    for (const raw of requestedRepositories) {
      if (typeof raw !== 'string') continue
      const trimmed = raw.trim()
      if (trimmed === '' || trimmed.includes('\0')) continue
      if (!isAbsolutePath(trimmed, platform) && p.isAbsolute(trimmed)) {
        log?.('warn', `Skipped repository path outside ${projectPath}: ${raw}`)
        continue
      }

      let normalizedInput = trimmed
      if (isAbsolutePath(trimmed, platform)) {
        const real = await resolveRealOrNearest(trimmed)
        if (real === null) {
          log?.('warn', `Skipped repository path outside ${projectPath}: ${raw}`)
          continue
        }
        normalizedInput = real
      } else {
        const joined = p.resolve(canonicalProjectRoot, trimmed)
        if (useFs && lstatFn) {
          const info = await lstatFn(joined).catch(() => null)
          if (info?.isSymbolicLink()) {
            const linked = await canonicalizeExisting(joined)
            if (linked === null) {
              log?.('warn', `Skipped repository path outside ${projectPath}: ${raw}`)
              continue
            }
            normalizedInput = linked
          }
        }
        if (normalizedInput === trimmed) {
          const existing = await canonicalizeExisting(joined)
          if (existing !== null) normalizedInput = existing
        }
      }

      let resolvedRepo: string | null = null
      if (knownAvailable.length > 0) {
        const matched = resolveRequestedRepositories({
          available: knownAvailable,
          requested: [normalizedInput],
          projectRoot: canonicalProjectRoot,
          platform,
        })
        if (matched.ok) {
          resolvedRepo = matched.resolved[0] ?? null
        } else if (matched.reason === 'ambiguous') {
          log?.(
            'warn',
            `Skipped ambiguous repository "${raw}" in ${projectPath}: matches ${matched.candidates.join(', ')}`,
          )
          continue
        }
      }

      if (resolvedRepo === null) {
        resolvedRepo = isAbsolutePath(normalizedInput, platform)
          ? p.resolve(normalizedInput)
          : p.resolve(canonicalProjectRoot, normalizedInput)
      }

      const admitted = await admitAbsolute(resolvedRepo)
      if (!admitted) {
        log?.('warn', `Skipped repository path outside ${projectPath}: ${raw}`)
        continue
      }
      requestedTargets.push(admitted)
    }
    const dedupedRequested = dedupeTargets(requestedTargets)
    if (
      dedupedRequested.length === 1 &&
      samePath(dedupedRequested[0]!.path, canonicalProjectRoot, platform)
    ) {
      return singleProjectTarget()
    }
    return dedupedRequested
  }

  // Priority 2: source repositories recorded on the session's worktree.
  if (hasWorktreeRepos) {
    if (
      validWorktree.length === 1 &&
      samePath(validWorktree[0]!.path, canonicalProjectRoot, platform)
    ) {
      return singleProjectTarget()
    }
    return validWorktree
  }

  // Priority 3: registered Git repositories on the project.
  if (validRegistered.length > 0) {
    if (
      validRegistered.length === 1 &&
      samePath(validRegistered[0]!.path, canonicalProjectRoot, platform)
    ) {
      return singleProjectTarget()
    }
    return validRegistered
  }

  return singleProjectTarget()
}
