// Local read-only Git repository inspection for team project binding.
//
// Security invariants:
// - Never mutates the user's main working tree or runs Git hooks/filters/submodules.
// - Never auto-binds by directory name; always compares canonical remote URL (and optional
//   immutable repository ID) against the project's signed type-2 repository locator.
// - Explicitly distinguishes same-name forks and disallowed Git hosts.

import { execFile } from 'node:child_process'
import { readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  compareGitRemoteToLocator,
  normalizeGitRemoteUrl,
  type DecryptedRepoLocator,
  type LocalRepoBindingRecord,
  type LocalRepoCandidate,
} from '@shared/teams'

const execFileAsync = promisify(execFile)
const GIT_INSPECT_TIMEOUT_MS = 8_000
const MAX_SCAN_ENTRIES = 64

function cleanGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    LC_ALL: 'C',
  }
}

async function runReadOnlyGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.file.allow=never', ...args],
      {
        cwd,
        env: cleanGitEnv(),
        timeout: GIT_INSPECT_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
      },
    )
    return stdout.trim()
  } catch {
    return null
  }
}

interface ParsedRemote {
  name: string
  url: string
}

function parseGitRemotes(output: string): ParsedRemote[] {
  const seen = new Set<string>()
  const remotes: ParsedRemote[] = []
  for (const line of output.split(/\r?\n/)) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim())
    if (!match) continue
    const name = match[1]!
    const url = match[2]!
    if (seen.has(name)) continue
    seen.add(name)
    remotes.push({ name, url })
  }
  // Prefer `origin` first for deterministic matching.
  remotes.sort((a, b) =>
    a.name === 'origin' ? -1 : b.name === 'origin' ? 1 : a.name.localeCompare(b.name),
  )
  return remotes
}

export interface InspectLocalRepoOptions {
  allowedGitHosts?: readonly string[] | null
  baselineCommit?: string | null
  localImmutableRepoId?: string | null
}

/**
 * Inspects a local directory against a project's signed repository locator without modifying
 * the repository or running any hooks/setup commands.
 */
export async function inspectLocalFolderForRepo(
  folderPath: string,
  locator: DecryptedRepoLocator,
  options?: InspectLocalRepoOptions,
): Promise<Omit<LocalRepoBindingRecord, 'projectId'>> {
  const checkedAt = Date.now()
  let canonicalPath: string
  try {
    const info = await stat(folderPath)
    if (!info.isDirectory()) {
      return {
        repoId: locator.repoId,
        localPath: folderPath,
        remoteName: 'origin',
        detectedRemoteUrl: null,
        detectedBranch: null,
        baselineCommit: options?.baselineCommit ?? null,
        status: 'needs-rebind',
        statusDetail: 'Path is not a directory',
        checkedAt,
      }
    }
    canonicalPath = await realpath(folderPath)
  } catch {
    return {
      repoId: locator.repoId,
      localPath: folderPath,
      remoteName: 'origin',
      detectedRemoteUrl: null,
      detectedBranch: null,
      baselineCommit: options?.baselineCommit ?? null,
      status: 'needs-rebind',
      statusDetail: 'Folder was moved or deleted',
      checkedAt,
    }
  }

  const topLevel = await runReadOnlyGit(canonicalPath, ['rev-parse', '--show-toplevel'])
  if (!topLevel) {
    return {
      repoId: locator.repoId,
      localPath: canonicalPath,
      remoteName: 'origin',
      detectedRemoteUrl: null,
      detectedBranch: null,
      baselineCommit: options?.baselineCommit ?? null,
      status: 'needs-rebind',
      statusDetail: 'Not a Git repository',
      checkedAt,
    }
  }

  const repoRoot = await realpath(topLevel).catch(() => topLevel)
  const remotesRaw = await runReadOnlyGit(repoRoot, ['remote', '-v'])
  const remotes = remotesRaw ? parseGitRemotes(remotesRaw) : []
  if (remotes.length === 0) {
    return {
      repoId: locator.repoId,
      localPath: repoRoot,
      remoteName: 'origin',
      detectedRemoteUrl: null,
      detectedBranch: null,
      baselineCommit: options?.baselineCommit ?? null,
      status: 'needs-rebind',
      statusDetail: 'No Git remote configured',
      checkedAt,
    }
  }

  const branch =
    (await runReadOnlyGit(repoRoot, ['symbolic-ref', '--short', 'HEAD'])) ??
    (await runReadOnlyGit(repoRoot, ['rev-parse', '--short', 'HEAD']))

  // Inspect remotes: prefer an exact match, otherwise classify the primary remote (origin).
  let chosen = remotes[0]!
  let comparison = compareGitRemoteToLocator(chosen.url, locator, {
    allowedGitHosts: options?.allowedGitHosts,
    localImmutableRepoId: options?.localImmutableRepoId,
  })
  for (const candidate of remotes) {
    const cmp = compareGitRemoteToLocator(candidate.url, locator, {
      allowedGitHosts: options?.allowedGitHosts,
      localImmutableRepoId: options?.localImmutableRepoId,
    })
    if (cmp === 'match') {
      chosen = candidate
      comparison = cmp
      break
    }
  }

  const sanitizedRemote =
    normalizeGitRemoteUrl(chosen.url)?.canonicalUrl ?? chosen.url.replace(/\/\/[^@]+@/, '//')

  if (comparison === 'host-disallowed') {
    return {
      repoId: locator.repoId,
      localPath: repoRoot,
      remoteName: chosen.name,
      detectedRemoteUrl: sanitizedRemote,
      detectedBranch: branch,
      baselineCommit: options?.baselineCommit ?? null,
      status: 'host-disallowed',
      statusDetail: 'Git host is not permitted by your company settings',
      checkedAt,
    }
  }

  if (comparison === 'fork') {
    return {
      repoId: locator.repoId,
      localPath: repoRoot,
      remoteName: chosen.name,
      detectedRemoteUrl: sanitizedRemote,
      detectedBranch: branch,
      baselineCommit: options?.baselineCommit ?? null,
      status: 'fork-mismatch',
      statusDetail: `Remote points to ${sanitizedRemote}, not ${locator.canonicalUrl}`,
      checkedAt,
    }
  }

  if (comparison !== 'match') {
    return {
      repoId: locator.repoId,
      localPath: repoRoot,
      remoteName: chosen.name,
      detectedRemoteUrl: sanitizedRemote,
      detectedBranch: branch,
      baselineCommit: options?.baselineCommit ?? null,
      status: 'needs-rebind',
      statusDetail: `Remote points to ${sanitizedRemote}`,
      checkedAt,
    }
  }

  // Verify default branch or required baseline commit when specified.
  if (options?.baselineCommit && /^[0-9a-f]{7,40}$/i.test(options.baselineCommit)) {
    const hasCommit = await runReadOnlyGit(repoRoot, [
      'cat-file',
      '-e',
      `${options.baselineCommit}^{commit}`,
    ])
    if (hasCommit === null) {
      return {
        repoId: locator.repoId,
        localPath: repoRoot,
        remoteName: chosen.name,
        detectedRemoteUrl: sanitizedRemote,
        detectedBranch: branch,
        baselineCommit: options.baselineCommit,
        status: 'needs-sync',
        statusDetail: `Missing baseline commit ${options.baselineCommit.slice(0, 7)}`,
        checkedAt,
      }
    }
  }

  return {
    repoId: locator.repoId,
    localPath: repoRoot,
    remoteName: chosen.name,
    detectedRemoteUrl: sanitizedRemote,
    detectedBranch: branch,
    baselineCommit: options?.baselineCommit ?? null,
    status: 'bound',
    checkedAt,
  }
}

/**
 * Read-only scan of immediate subdirectories under `searchRoots` to suggest local folders
 * matching or forking the project's repository. Never binds automatically.
 */
export async function scanCandidateFoldersForRepo(
  searchRoots: readonly string[],
  locator: DecryptedRepoLocator,
  options?: InspectLocalRepoOptions,
): Promise<LocalRepoCandidate[]> {
  const seenRoots = new Set<string>()
  const candidateDirs: string[] = []

  for (const root of searchRoots) {
    if (candidateDirs.length >= MAX_SCAN_ENTRIES) break
    try {
      const entries = await readdir(root, { withFileTypes: true })
      for (const entry of entries) {
        if (candidateDirs.length >= MAX_SCAN_ENTRIES) break
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        candidateDirs.push(join(root, entry.name))
      }
    } catch {
      // Skip unreadable directories quietly.
    }
  }

  const results: LocalRepoCandidate[] = []
  for (const dir of candidateDirs) {
    const inspected = await inspectLocalFolderForRepo(dir, locator, options)
    if (seenRoots.has(inspected.localPath)) continue
    seenRoots.add(inspected.localPath)
    if (!inspected.detectedRemoteUrl) continue

    const mappedStatus: LocalRepoCandidate['status'] =
      inspected.status === 'bound'
        ? 'match'
        : inspected.status === 'fork-mismatch'
          ? 'fork'
          : inspected.status === 'host-disallowed'
            ? 'host-disallowed'
            : inspected.status === 'needs-sync'
              ? 'needs-sync'
              : 'mismatch'

    if (mappedStatus === 'mismatch') continue
    results.push({
      localPath: inspected.localPath,
      remoteName: inspected.remoteName,
      remoteUrl: inspected.detectedRemoteUrl,
      branch: inspected.detectedBranch,
      status: mappedStatus,
      detail: inspected.statusDetail,
    })
  }

  // Exact matches first, then needs-sync, then forks.
  const order: Record<LocalRepoCandidate['status'], number> = {
    match: 0,
    'needs-sync': 1,
    fork: 2,
    'host-disallowed': 3,
    mismatch: 4,
    'no-remote': 5,
  }
  results.sort((a, b) => order[a.status] - order[b.status])
  return results
}
