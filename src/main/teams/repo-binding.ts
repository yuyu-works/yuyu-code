// Local read-only Git repository inspection for team project binding.
//
// Security invariants:
// - Never mutates the user's main working tree or runs Git hooks/filters/submodules.
// - Never runs a program from the chosen folder, which on Windows a bare `git` would look in first.
// - Never auto-binds by directory name; always compares canonical remote URL (and optional
//   immutable repository ID) against the project's signed type-2 repository locator.
// - Explicitly distinguishes same-name forks and disallowed Git hosts.

import { realpath, stat } from 'node:fs/promises'
import {
  compareGitRemoteToLocator,
  normalizeGitRemoteUrl,
  type DecryptedRepoLocator,
  type LocalRepoBindingRecord,
} from '@shared/teams'
import { createExec, type Exec } from '../../agent-host/git/exec'

const GIT_INSPECT_TIMEOUT_MS = 8_000

function cleanGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    LC_ALL: 'C',
  }
}

const git = createExec(cleanGitEnv)

async function runGit(
  exec: Exec,
  cwd: string,
  args: string[],
  maxBuffer = 512 * 1024,
): Promise<string | null> {
  const { code, stdout } = await exec(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.file.allow=never', ...args],
    { cwd, timeoutMs: GIT_INSPECT_TIMEOUT_MS, maxBuffer },
  )
  return code === 0 ? stdout.trim() : null
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

/** Whether a commit has submodules, at any depth. Throws when that cannot be found out. */
export async function hasSubmodules(repoRoot: string, commit: string): Promise<boolean> {
  // Anything else could be a branch, which moves, or an option.
  if (!COMMIT.test(commit)) throw new Error('A commit is named by its whole hash')
  // `-d` leaves the files out. It names folders, and submodules by their own mode.
  const args = ['ls-tree', '-r', '-d', commit]
  const folders = await runGit(git.exec, repoRoot, args, 64 * 1024 * 1024)
  if (folders === null) throw new Error('The folders of a commit could not be listed')
  return /^160000 /m.test(folders)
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
  /** Replaces what runs git, for tests. */
  exec?: Exec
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
  const runReadOnlyGit = (cwd: string, args: string[]) =>
    runGit(options?.exec ?? git.exec, cwd, args)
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
  if (options?.baselineCommit && /^[0-9a-f]{7,64}$/i.test(options.baselineCommit)) {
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

  // Asked for none, it names the folder's own, up to where its branch was last pushed: whoever
  // takes a task that starts there has to be able to fetch it.
  const baselineCommit =
    options?.baselineCommit ??
    (await runReadOnlyGit(repoRoot, ['merge-base', 'HEAD', '@{upstream}'])) ??
    (await runReadOnlyGit(repoRoot, ['rev-parse', '--verify', 'HEAD^{commit}']))

  return {
    repoId: locator.repoId,
    localPath: repoRoot,
    remoteName: chosen.name,
    detectedRemoteUrl: sanitizedRemote,
    detectedBranch: branch,
    baselineCommit,
    status: 'bound',
    checkedAt,
  }
}
