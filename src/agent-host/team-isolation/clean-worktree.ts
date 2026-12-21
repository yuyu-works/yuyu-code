// Trusted host-side preparation of an isolated team repository checkout and read-only
// plain-text team skills. Never shares the main repository's `.git` directory, never copies
// personal `.env` or `.worktreeinclude` files, never runs Git hooks or project setup commands,
// and never deletes un-delivered changes automatically on stop or revocation.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  teamAttemptBranchName,
  type TeamApprovedPromptInput,
  type TeamApprovedSkillInput,
  type TeamManifestPrompt,
  type TeamManifestSkill,
  type TeamRepoInstructionEntry,
  type TeamWorktreeInspection,
} from '@shared/team-isolation'

const COMMIT_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/
const ALLOWED_SKILL_EXTENSIONS = new Set(['.md', '.markdown', '.txt'])
const MAX_SKILL_COUNT = 32
const MAX_SKILL_BYTES = 256 * 1024
const MAX_PROMPT_COUNT = 16
const MAX_PROMPT_BYTES = 256 * 1024
const GIT_CMD_TIMEOUT_MS = 60_000

const REPO_INSTRUCTION_CANDIDATES: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'CONVENTIONS.md',
  '.cursorrules',
  '.github/copilot-instructions.md',
  '.pi/AGENTS.md',
]

const HARDENED_GIT_FLAGS: readonly string[] = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'submodule.recurse=false',
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'filter.lfs.smudge=',
  '-c',
  'filter.lfs.process=',
  '-c',
  'core.attributesfile=/dev/null',
  '-c',
  'credential.helper=',
]

interface GitExecResult {
  code: number
  stdout: string
  stderr: string
}

function hardenedGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: '/nonexistent',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false',
    GIT_SSH_COMMAND: '/bin/false',
    LC_ALL: 'C',
  }
}

function runGit(args: readonly string[], cwd?: string): Promise<GitExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...HARDENED_GIT_FLAGS, ...args],
      {
        cwd,
        env: hardenedGitEnv(),
        timeout: GIT_CMD_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout, stderr })
          return
        }
        const code = typeof error.code === 'number' ? error.code : 1
        if (error.killed) {
          reject(new Error(`git timed out after ${GIT_CMD_TIMEOUT_MS}ms`))
          return
        }
        resolve({ code, stdout: stdout ?? '', stderr: stderr ?? error.message })
      },
    )
  })
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * Strips embedded credentials, query strings, fragments, and trailing `.git` from a Git remote
 * URL so bound repositories can be verified without exposing secrets.
 */
export function normalizeGitRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null
  const scpMatch = /^(?:[^@\s/]+@)?([A-Za-z0-9.-]+):([^\s]+)$/.exec(trimmed)
  if (scpMatch && !trimmed.includes('://')) {
    const host = scpMatch[1]!.toLowerCase()
    const repoPath = scpMatch[2]!
      .replace(/^\/+/, '')
      .replace(/\.git$/i, '')
      .replace(/\/+$/, '')
    return repoPath ? `${host}/${repoPath}` : null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'ssh:') {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  const port = parsed.port ? `:${parsed.port}` : ''
  const repoPath = parsed.pathname
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
  return host && repoPath ? `${host}${port}/${repoPath}` : null
}

export interface VerifiedSourceRepo {
  canonicalRepoRoot: string
  resolvedCommit: string
  remoteUrl: string | null
  repoInstructions: TeamRepoInstructionEntry[]
}

/**
 * Performs read-only metadata verification on a bound local Git repository and baseline commit:
 * - Resolves the canonical repository root via `realpath`.
 * - Verifies `baseCommit` is a full commit SHA present in the repository.
 * - Optionally verifies the `origin` remote matches `expectedRemoteUrl` (credential-stripped).
 * - Reads repository-committed instruction files directly from `baseCommit` (never working tree).
 */
export async function verifySourceRepository(input: {
  sourceRepoPath: string
  baseCommit: string
  expectedRemoteUrl?: string | null
}): Promise<VerifiedSourceRepo> {
  const baseCommit = input.baseCommit.trim()
  if (!COMMIT_OID_RE.test(baseCommit)) {
    throw new Error('Baseline commit must be a full 40- or 64-character hexadecimal commit SHA.')
  }
  const canonicalPath = await realpath(input.sourceRepoPath).catch(() => null)
  if (!canonicalPath) {
    throw new Error('Bound local repository path does not exist.')
  }
  const top = await runGit(['-C', canonicalPath, 'rev-parse', '--show-toplevel'])
  if (top.code !== 0) {
    throw new Error(`Bound path is not a valid Git repository: ${top.stderr.trim()}`)
  }
  const canonicalRepoRoot = await realpath(top.stdout.trim())

  const verifiedCommit = await runGit([
    '-C',
    canonicalRepoRoot,
    'rev-parse',
    '--verify',
    '--quiet',
    `${baseCommit}^{commit}`,
  ])
  if (verifiedCommit.code !== 0) {
    throw new Error(`Baseline commit ${baseCommit} is missing from the bound local repository.`)
  }
  const resolvedCommit = verifiedCommit.stdout.trim().toLowerCase()
  if (resolvedCommit !== baseCommit.toLowerCase()) {
    throw new Error('Resolved commit SHA does not match requested baseline commit.')
  }

  let remoteUrl: string | null = null
  const originRes = await runGit(['-C', canonicalRepoRoot, 'remote', 'get-url', 'origin'])
  if (originRes.code === 0) {
    remoteUrl = normalizeGitRemoteUrl(originRes.stdout.trim())
  }
  if (input.expectedRemoteUrl) {
    const want = normalizeGitRemoteUrl(input.expectedRemoteUrl)
    if (!want || !remoteUrl || want !== remoteUrl) {
      throw new Error(
        'Bound local repository remote URL does not match the expected team repository.',
      )
    }
  }

  const repoInstructions: TeamRepoInstructionEntry[] = []
  for (const relPath of REPO_INSTRUCTION_CANDIDATES) {
    const shown = await runGit(['-C', canonicalRepoRoot, 'show', `${resolvedCommit}:${relPath}`])
    if (shown.code === 0) {
      repoInstructions.push({
        path: relPath,
        sha256: sha256Hex(shown.stdout),
        source: 'repository',
        grantsPermissions: false,
      })
    }
  }

  return {
    canonicalRepoRoot,
    resolvedCommit,
    remoteUrl,
    repoInstructions,
  }
}

/** Validates plain-text approved team skills and returns their manifest metadata. */
export function validateApprovedTeamSkills(
  skills: readonly TeamApprovedSkillInput[] | undefined,
): TeamManifestSkill[] {
  if (!skills || skills.length === 0) return []
  if (skills.length > MAX_SKILL_COUNT) {
    throw new Error(`Too many team skills (max ${MAX_SKILL_COUNT}).`)
  }
  const seenIds = new Set<string>()
  const out: TeamManifestSkill[] = []
  for (const skill of skills) {
    const id = skill.id.trim()
    if (!id || !SAFE_SEGMENT_RE.test(id) || id === '.' || id === '..') {
      throw new Error(`Invalid team skill id: "${skill.id}"`)
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate team skill id: "${id}"`)
    }
    seenIds.add(id)

    const filename = skill.filename.trim()
    if (
      !filename ||
      filename.includes('/') ||
      filename.includes('\\') ||
      filename === '.' ||
      filename === '..' ||
      !SAFE_SEGMENT_RE.test(filename)
    ) {
      throw new Error(`Invalid team skill filename: "${skill.filename}"`)
    }
    const ext = path.posix.extname(filename).toLowerCase()
    if (!ALLOWED_SKILL_EXTENSIONS.has(ext)) {
      throw new Error(
        `Team skill "${id}" must be plain text (.md/.markdown/.txt); rejected "${filename}".`,
      )
    }
    if (typeof skill.content !== 'string' || skill.content.includes('\0')) {
      throw new Error(`Team skill "${id}" contains binary or non-string content.`)
    }
    if (skill.content.startsWith('#!')) {
      throw new Error(`Team skill "${id}" contains an executable shebang and is prohibited.`)
    }
    const byteLength = Buffer.byteLength(skill.content, 'utf8')
    if (byteLength > MAX_SKILL_BYTES) {
      throw new Error(`Team skill "${id}" exceeds maximum size (${MAX_SKILL_BYTES} bytes).`)
    }
    const actualHash = sha256Hex(skill.content)
    if (skill.sha256.trim().toLowerCase() !== actualHash) {
      throw new Error(`Team skill "${id}" SHA-256 digest mismatch.`)
    }
    out.push({
      id,
      name: skill.name.trim() || id,
      version: skill.version.trim() || '0',
      filename,
      sha256: actualHash,
      source: 'team_approved',
      format: 'plain_text',
    })
  }
  return out
}

/** Validates plain-text approved team prompts and returns their manifest metadata. */
export function validateApprovedTeamPrompts(
  prompts: readonly TeamApprovedPromptInput[] | undefined,
): TeamManifestPrompt[] {
  if (!prompts || prompts.length === 0) return []
  if (prompts.length > MAX_PROMPT_COUNT) {
    throw new Error(`Too many team prompts (max ${MAX_PROMPT_COUNT}).`)
  }
  const seenIds = new Set<string>()
  const out: TeamManifestPrompt[] = []
  for (const prompt of prompts) {
    const id = prompt.id.trim()
    if (!id || !SAFE_SEGMENT_RE.test(id) || id === '.' || id === '..') {
      throw new Error(`Invalid team prompt id: "${prompt.id}"`)
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate team prompt id: "${id}"`)
    }
    seenIds.add(id)
    if (typeof prompt.content !== 'string' || prompt.content.includes('\0')) {
      throw new Error(`Team prompt "${id}" contains binary or non-string content.`)
    }
    if (Buffer.byteLength(prompt.content, 'utf8') > MAX_PROMPT_BYTES) {
      throw new Error(`Team prompt "${id}" exceeds maximum size (${MAX_PROMPT_BYTES} bytes).`)
    }
    const actualHash = sha256Hex(prompt.content)
    if (prompt.sha256.trim().toLowerCase() !== actualHash) {
      throw new Error(`Team prompt "${id}" SHA-256 digest mismatch.`)
    }
    out.push({
      id,
      name: prompt.name.trim() || id,
      version: prompt.version.trim() || '0',
      sha256: actualHash,
      source: 'team_approved',
    })
  }
  return out
}

/** Stages validated plain-text team skills read-only under `skillsDir`. */
export async function stageApprovedTeamSkills(
  skillsDir: string,
  skills: readonly TeamApprovedSkillInput[] | undefined,
): Promise<{ manifest: TeamManifestSkill[]; skillDirs: string[] }> {
  const manifest = validateApprovedTeamSkills(skills)
  await mkdir(skillsDir, { recursive: true, mode: 0o755 })
  const skillDirs: string[] = []
  for (const skill of skills ?? []) {
    const id = skill.id.trim()
    const subDir = path.join(skillsDir, id)
    await mkdir(subDir, { recursive: true, mode: 0o755 })
    const filePath = path.join(subDir, skill.filename.trim())
    await writeFile(filePath, skill.content, { encoding: 'utf8', mode: 0o444 })
    await chmod(filePath, 0o444)
    skillDirs.push(subDir)
  }
  return { manifest, skillDirs }
}

export interface PreparedIsolatedWorktree {
  workspacePath: string
  branch: string
  baseCommit: string
}

/**
 * Verifies no checked-out symlink inside `workspacePath` escapes `workspacePath`.
 * Symlinks pointing outside are rejected so they cannot bridge out of the workspace.
 */
async function assertNoEscapingSymlinks(workspacePath: string): Promise<void> {
  const rootReal = await realpath(workspacePath)
  const queue = [rootReal]
  while (queue.length > 0) {
    const dir = queue.pop()!
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      const info = await lstat(full)
      if (info.isSymbolicLink()) {
        const resolved = await realpath(full).catch(() => null)
        if (resolved !== null) {
          const rel = path.relative(rootReal, resolved)
          if (rel.startsWith('..') || path.isAbsolute(rel)) {
            throw new Error(`Checked-out symlink escapes isolated workspace: ${entry.name}`)
          }
        }
      } else if (info.isDirectory()) {
        queue.push(full)
      }
    }
  }
}

/**
 * Creates a standalone isolated Git repository at `workspacePath` checked out to `baseCommit` on
 * a unique attempt branch (`team/<task>/attempt-<attempt>`).
 *
 * Security invariants:
 * - Never shares the source repository's `.git` directory or object hardlinks (`--no-local --no-hardlinks`).
 * - Strips all remotes and unrelated refs so credentials and sibling branches never enter the sandbox.
 * - Disables Git hooks, external filters, fsmonitor, and recursive submodules.
 * - Never copies `.env` or `.worktreeinclude` files and never runs project setup scripts.
 * - Refuses to overwrite an existing `workspacePath`.
 */
export async function createIsolatedTeamWorktree(input: {
  sourceRepoRoot: string
  baseCommit: string
  workspacePath: string
  taskId: string
  attempt: number
  /** Rejects symlinks pointing outside workspace when true (default false for testing symlink-escape blocking in sandbox). */
  rejectEscapingSymlinks?: boolean
}): Promise<PreparedIsolatedWorktree> {
  const existing = await stat(input.workspacePath).catch(() => null)
  if (existing !== null) {
    throw new Error('Isolated team workspace path already exists; refusing to overwrite attempt.')
  }

  const branch = teamAttemptBranchName(input.taskId, input.attempt)
  await mkdir(path.dirname(input.workspacePath), { recursive: true, mode: 0o700 })

  // Clone with --no-local --no-hardlinks --no-checkout so objects are copied independently
  // without hardlinks, alternates, or executing any checkout hooks/filters.
  const cloneRes = await runGit([
    'clone',
    '--quiet',
    '--no-local',
    '--no-hardlinks',
    '--no-checkout',
    '--no-tags',
    '--',
    input.sourceRepoRoot,
    input.workspacePath,
  ])
  if (cloneRes.code !== 0) {
    await rm(input.workspacePath, { recursive: true, force: true }).catch(() => {})
    throw new Error(`Failed to create isolated repository clone: ${cloneRes.stderr.trim()}`)
  }

  try {
    // Verify the exact commit exists in the standalone clone, remove origin and every unrelated
    // ref, clear sample hooks, and lock local Git config before checking out files.
    const commitCheck = await runGit([
      '-C',
      input.workspacePath,
      'rev-parse',
      '--verify',
      '--quiet',
      `${input.baseCommit}^{commit}`,
    ])
    if (commitCheck.code !== 0) {
      throw new Error(`Baseline commit ${input.baseCommit} was not reachable in isolated clone.`)
    }

    await runGit(['-C', input.workspacePath, 'remote', 'remove', 'origin'])

    // Remove all sample/copied hooks inside the standalone repo and pin core.hooksPath=/dev/null.
    const hooksDir = path.join(input.workspacePath, '.git', 'hooks')
    await rm(hooksDir, { recursive: true, force: true })
    await mkdir(hooksDir, { recursive: true, mode: 0o555 })
    await runGit(['-C', input.workspacePath, 'config', 'core.hooksPath', '/dev/null'])
    await runGit(['-C', input.workspacePath, 'config', 'core.fsmonitor', 'false'])
    await runGit(['-C', input.workspacePath, 'config', 'submodule.recurse', 'false'])
    await runGit(['-C', input.workspacePath, 'config', 'protocol.ext.allow', 'never'])

    // Delete all refs other than our new attempt branch so sibling branches never leak in.
    const refsRes = await runGit(['-C', input.workspacePath, 'for-each-ref', '--format=%(refname)'])
    const checkoutRes = await runGit([
      '-C',
      input.workspacePath,
      'checkout',
      '--quiet',
      '-B',
      branch,
      input.baseCommit,
    ])
    if (checkoutRes.code !== 0) {
      throw new Error(`Failed to checkout baseline commit: ${checkoutRes.stderr.trim()}`)
    }
    const keepRef = `refs/heads/${branch}`
    for (const ref of refsRes.stdout.split(/\r?\n/)) {
      const trimmed = ref.trim()
      if (!trimmed || trimmed === keepRef || trimmed === 'HEAD') continue
      await runGit(['-C', input.workspacePath, 'update-ref', '-d', trimmed])
    }

    if (input.rejectEscapingSymlinks) {
      await assertNoEscapingSymlinks(input.workspacePath)
    }

    return {
      workspacePath: input.workspacePath,
      branch,
      baseCommit: input.baseCommit,
    }
  } catch (error) {
    await rm(input.workspacePath, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** Inspects a preserved isolated worktree for uncommitted files and unpushed commits. */
export async function inspectIsolatedWorktree(input: {
  runId: string
  workspacePath: string
  branch: string
  baseCommit: string
}): Promise<TeamWorktreeInspection> {
  const exists = (await stat(input.workspacePath).catch(() => null))?.isDirectory() ?? false
  if (!exists) {
    return {
      runId: input.runId,
      branch: input.branch,
      baseCommit: input.baseCommit,
      exists: false,
      dirtyFiles: [],
      aheadCommits: 0,
    }
  }
  const canonicalWorkspace = await realpath(input.workspacePath).catch(() => input.workspacePath)
  const safeDirArgs = ['-c', `safe.directory=${canonicalWorkspace}`]
  const statusRes = await runGit([
    ...safeDirArgs,
    '-C',
    canonicalWorkspace,
    'status',
    '--porcelain=v1',
    '-uall',
  ])
  if (statusRes.code !== 0) {
    throw new Error(`Failed to inspect isolated worktree status: ${statusRes.stderr.trim()}`)
  }
  const dirtyFiles = statusRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const aheadRes = await runGit([
    ...safeDirArgs,
    '-C',
    canonicalWorkspace,
    'rev-list',
    '--count',
    `${input.baseCommit}..HEAD`,
  ])
  if (aheadRes.code !== 0) {
    throw new Error(`Failed to inspect isolated worktree commits: ${aheadRes.stderr.trim()}`)
  }
  const aheadCommits = Number.parseInt(aheadRes.stdout.trim(), 10) || 0
  return {
    runId: input.runId,
    branch: input.branch,
    baseCommit: input.baseCommit,
    exists: true,
    dirtyFiles,
    aheadCommits,
  }
}
