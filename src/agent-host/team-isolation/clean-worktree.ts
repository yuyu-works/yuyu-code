// Trusted host-side preparation of an isolated team repository checkout and read-only
// plain-text team skills.
//
// Security invariants:
// - Transfers ONLY Git objects reachable from the verified `baseCommit` via `pack-objects --revs`
//   and `unpack-objects`, so objects from sibling branches, tags, and stashes never enter
//   `/workspace/.git/objects`.
// - Never shares the main repository's `.git` directory or object hardlinks, never copies `.env`
//   or `.worktreeinclude` files, never runs Git hooks or project setup commands.
// - Rejects escaping and dangling symlinks by default (`readlink` + `realpath`).
// - Locks `.git/config` to a deterministic minimal allowlisted config and verifies `.git`
//   integrity before host-side Git inspection or handoff.

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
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
import { compareGitRemoteToLocator } from '@shared/teams/git-url'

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
  '-c',
  'uploadpack.packObjectsHook=',
]

/** Deterministic minimal `.git/config` written to every isolated team repository. */
export const ISOLATED_GIT_CONFIG_CONTENT = [
  '[core]',
  '\trepositoryformatversion = 0',
  '\tfilemode = true',
  '\tbare = false',
  '\tlogallrefupdates = false',
  '\thooksPath = /dev/null',
  '\tfsmonitor = false',
  '\tattributesfile = /dev/null',
  '[submodule]',
  '\trecurse = false',
  '[protocol "ext"]',
  '\tallow = never',
  '[credential]',
  '\thelper =',
  '',
].join('\n')

/** The config with the team's repository as `origin`, for the member to push to. */
function isolatedGitConfig(originUrl: string | null | undefined): string {
  if (!originUrl) return ISOLATED_GIT_CONFIG_CONTENT
  const url = originUrl.replace(/["\\]/g, '\\$&')
  const fetch = '+refs/heads/*:refs/remotes/origin/*'
  return `${ISOLATED_GIT_CONFIG_CONTENT}[remote "origin"]\n\turl = "${url}"\n\tfetch = ${fetch}\n`
}

/**
 * A line of what Git and editors add at the end of a config about branches, such as where
 * `git push -u` sent one. Nothing said of a branch makes an inspection run or reach anything.
 */
const BRANCH_NOTE_RE = /^(?:\[branch "[^"\\]*"\]|\t[A-Za-z][A-Za-z0-9-]* = [^\\]*)?$/

function withoutBranchNotes(config: string): string {
  const at = config.indexOf('\n[branch "') + 1
  const notes = config.slice(at).split('\n')
  return at > 0 && notes.every((line) => BRANCH_NOTE_RE.test(line)) ? config.slice(0, at) : config
}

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

/**
 * Streams ONLY the Git objects reachable from `baseCommit` out of `sourceRepoRoot` into
 * `workspacePath` via `pack-objects --revs --stdout` -> `unpack-objects`, leaving `sourceRepoRoot`
 * untouched and preventing any sibling branch, tag, or stash objects from entering the checkout.
 */
function copyReachableCommitObjects(
  sourceRepoRoot: string,
  workspacePath: string,
  baseCommit: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const env = hardenedGitEnv()
    const pack = spawn(
      'git',
      [...HARDENED_GIT_FLAGS, '-C', sourceRepoRoot, 'pack-objects', '--revs', '--stdout', '-q'],
      { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    )
    const unpack = spawn(
      'git',
      [...HARDENED_GIT_FLAGS, '-C', workspacePath, 'unpack-objects', '-q'],
      { env, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
    )

    let packErr = ''
    let unpackErr = ''
    pack.stderr.setEncoding('utf8').on('data', (c: string) => {
      packErr += c
    })
    unpack.stderr.setEncoding('utf8').on('data', (c: string) => {
      unpackErr += c
    })

    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      pack.kill('SIGKILL')
      unpack.kill('SIGKILL')
      reject(new Error(`Isolated object export timed out after ${GIT_CMD_TIMEOUT_MS}ms`))
    }, GIT_CMD_TIMEOUT_MS)

    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      pack.kill('SIGKILL')
      unpack.kill('SIGKILL')
      reject(err)
    }

    pack.on('error', fail)
    unpack.on('error', fail)
    unpack.stdin.on('error', () => {
      // Handled by exit code checks below.
    })

    pack.stdout.pipe(unpack.stdin)
    pack.stdin.end(`${baseCommit}\n`)

    let packCode: number | null = null
    let unpackCode: number | null = null
    const maybeDone = (): void => {
      if (packCode === null || unpackCode === null || settled) return
      settled = true
      clearTimeout(timer)
      if (packCode !== 0 || unpackCode !== 0) {
        reject(
          new Error(
            `Failed to export baseline commit objects (pack=${packCode} ${packErr.trim()}, unpack=${unpackCode} ${unpackErr.trim()})`,
          ),
        )
        return
      }
      resolve()
    }

    pack.once('close', (code) => {
      packCode = code ?? 1
      maybeDone()
    })
    unpack.once('close', (code) => {
      unpackCode = code ?? 1
      maybeDone()
    })
  })
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

export const ISOLATED_GIT_CONFIG_SHA256 = sha256Hex(ISOLATED_GIT_CONFIG_CONTENT)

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

/**
 * A remote's address as Git takes it, for the worktree's config, which the agent can read. Leaves
 * out all that may be a secret: whatever is before the host, but for the login name of SSH, and
 * whatever follows the path. Null for anything but HTTP and SSH.
 */
export function publicRemoteUrl(raw: string): string | null {
  const address = raw.trim()
  if (/^(?:[\w.-]+@)?[A-Za-z0-9][A-Za-z0-9.-]*:(?!\/\/)[^:@\s][^@\s]*$/.test(address))
    return address
  if (/\s/.test(address) || !URL.canParse(address)) return null
  const url = new URL(address)
  if (!['https:', 'http:', 'ssh:'].includes(url.protocol)) return null
  if (url.protocol !== 'ssh:') url.username = ''
  url.password = url.search = url.hash = ''
  return url.href
}

export interface VerifiedSourceRepo {
  canonicalRepoRoot: string
  resolvedCommit: string
  remoteUrl: string | null
  /** The same remote for the worktree's config. */
  originUrl: string | null
  repoInstructions: TeamRepoInstructionEntry[]
}

/**
 * Performs read-only metadata verification on a bound local Git repository and baseline commit:
 * - Resolves the canonical repository root via `realpath`.
 * - Verifies `baseCommit` is a full commit SHA present in the repository.
 * - Optionally verifies the remote `remoteName` matches `expectedRemoteUrl` (credential-stripped).
 * - Reads repository-committed instruction files directly from `baseCommit` (never working tree).
 */
export async function verifySourceRepository(input: {
  sourceRepoPath: string
  baseCommit: string
  expectedRemoteUrl?: string | null
  /** `origin` unless given. */
  remoteName?: string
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

  const remoteName = input.remoteName ?? 'origin'
  const remoteRes = await runGit(['-C', canonicalRepoRoot, 'remote', 'get-url', '--', remoteName])
  const remote = remoteRes.code === 0 ? remoteRes.stdout.trim() : ''
  if (input.expectedRemoteUrl) {
    const locator = { canonicalUrl: input.expectedRemoteUrl }
    if (compareGitRemoteToLocator(remote, locator) !== 'match') {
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
    remoteUrl: normalizeGitRemoteUrl(remote),
    originUrl: publicRemoteUrl(remote),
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
  gitConfigSha256: string
}

/**
 * Verifies every symlink inside `workspacePath` stays strictly inside `workspacePath`:
 * - Rejects ALL absolute symlink targets (catches dangling links targeting sandbox paths such as
 *   `/sandbox-runtime/...`, `/proc/1/environ`, or `/run/yuyu-egress/api.sock`).
 * - Rejects relative symlink targets that lexically escape `workspacePath`.
 * - Rejects dangling or cyclic symlinks (`realpath` failure) and any target resolving outside root.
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
        const rawTarget = await readlink(full)
        if (!rawTarget || rawTarget.includes('\0') || path.isAbsolute(rawTarget)) {
          throw new Error(
            `Checked-out symlink uses prohibited absolute or invalid target: ${entry.name}`,
          )
        }
        const lexicalResolved = path.resolve(path.dirname(full), rawTarget)
        const lexicalRel = path.relative(rootReal, lexicalResolved)
        if (lexicalRel.startsWith('..') || path.isAbsolute(lexicalRel)) {
          throw new Error(`Checked-out symlink lexically escapes isolated workspace: ${entry.name}`)
        }
        const resolved = await realpath(full).catch(() => null)
        if (resolved === null) {
          throw new Error(
            `Checked-out dangling or cyclic symlink is prohibited in isolated workspace: ${entry.name}`,
          )
        }
        const rel = path.relative(rootReal, resolved)
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          throw new Error(`Checked-out symlink escapes isolated workspace: ${entry.name}`)
        }
      } else if (info.isDirectory()) {
        queue.push(full)
      }
    }
  }
}

/**
 * Removes an isolated run or worktree directory on the host even if subdirectories or files inside
 * have read-only permissions (e.g., locked `.git` metadata or read-only build artifacts).
 * Never follows symlinks when restoring owner write bits.
 */
export async function removeIsolatedDirectory(targetPath: string): Promise<void> {
  const rootInfo = await lstat(targetPath).catch(() => null)
  if (!rootInfo) return
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    await rm(targetPath, { force: true })
    return
  }

  const queue: string[] = [targetPath]
  while (queue.length > 0) {
    const current = queue.shift()!
    const currentInfo = await lstat(current).catch(() => null)
    if (!currentInfo || currentInfo.isSymbolicLink() || !currentInfo.isDirectory()) continue
    if ((currentInfo.mode & 0o700) !== 0o700) {
      await chmod(current, 0o700)
    }
    const entries = await readdir(current)
    for (const name of entries) {
      const full = path.join(current, name)
      const entryInfo = await lstat(full).catch(() => null)
      if (!entryInfo || entryInfo.isSymbolicLink()) continue
      if (entryInfo.isDirectory()) {
        queue.push(full)
      } else if (entryInfo.isFile() && (entryInfo.mode & 0o200) === 0) {
        await chmod(full, 0o600)
      }
    }
  }

  await rm(targetPath, { recursive: true, force: true })
}

/**
 * Takes the right to write from a folder and all that is in it. Follows no symlink. One that is not
 * there needs nothing.
 */
export async function makeReadOnly(targetPath: string): Promise<void> {
  const info = await lstat(targetPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info || !(info.isDirectory() || info.isFile())) return
  if (info.isDirectory()) {
    for (const name of await readdir(targetPath)) await makeReadOnly(path.join(targetPath, name))
  }
  await chmod(targetPath, info.mode & 0o555)
}

/**
 * Creates a standalone isolated Git repository at `workspacePath` checked out to `baseCommit` on
 * a unique attempt branch (`team/<task>/attempt-<attempt>`).
 *
 * Security invariants:
 * - Exports ONLY objects reachable from `baseCommit` via `pack-objects --revs` + `unpack-objects`,
 *   excluding all sibling branch, tag, and stash objects from `/workspace/.git/objects`.
 * - Writes a locked minimal `.git/config` and empty `.git/hooks` (mounted read-only in sandbox).
 * - Never copies `.env` or `.worktreeinclude` files and never runs project setup scripts.
 * - Rejects escaping and dangling symlinks by default (`rejectEscapingSymlinks !== false`).
 * - Refuses to overwrite an existing `workspacePath`.
 */
export async function createIsolatedTeamWorktree(input: {
  sourceRepoRoot: string
  baseCommit: string
  workspacePath: string
  taskId: string
  attempt: number
  /** What `origin` is in the worktree, see `publicRemoteUrl`. None without it. */
  originUrl?: string | null
  /** Rejects escaping, absolute, and dangling symlinks (default true). */
  rejectEscapingSymlinks?: boolean
}): Promise<PreparedIsolatedWorktree> {
  const existing = await stat(input.workspacePath).catch(() => null)
  if (existing !== null) {
    throw new Error('Isolated team workspace path already exists; refusing to overwrite attempt.')
  }

  const branch = teamAttemptBranchName(input.taskId, input.attempt)
  await mkdir(input.workspacePath, { recursive: true, mode: 0o755 })

  try {
    const initRes = await runGit([
      'init',
      '--quiet',
      '--initial-branch',
      branch,
      input.workspacePath,
    ])
    if (initRes.code !== 0) {
      throw new Error(`Failed to initialize isolated repository: ${initRes.stderr.trim()}`)
    }

    // Remove all default sample hooks and lock .git/config & .git/info before unpacking objects.
    const dotGit = path.join(input.workspacePath, '.git')
    const hooksDir = path.join(dotGit, 'hooks')
    const infoDir = path.join(dotGit, 'info')
    const configPath = path.join(dotGit, 'config')

    await rm(hooksDir, { recursive: true, force: true })
    await mkdir(hooksDir, { recursive: true, mode: 0o555 })
    await chmod(hooksDir, 0o555)

    await rm(infoDir, { recursive: true, force: true })
    await mkdir(infoDir, { recursive: true, mode: 0o555 })
    await chmod(infoDir, 0o555)

    const config = isolatedGitConfig(input.originUrl)
    await writeFile(configPath, config, { encoding: 'utf8', mode: 0o444 })
    await chmod(configPath, 0o444)

    // Transfer ONLY objects reachable from baseCommit (no sibling branches, tags, or stashes).
    await copyReachableCommitObjects(input.sourceRepoRoot, input.workspacePath, input.baseCommit)

    const commitCheck = await runGit([
      '-C',
      input.workspacePath,
      'rev-parse',
      '--verify',
      '--quiet',
      `${input.baseCommit}^{commit}`,
    ])
    if (commitCheck.code !== 0) {
      throw new Error(`Baseline commit ${input.baseCommit} missing after isolated object export.`)
    }

    const refRes = await runGit([
      '-C',
      input.workspacePath,
      'update-ref',
      `refs/heads/${branch}`,
      input.baseCommit,
    ])
    if (refRes.code !== 0) {
      throw new Error(`Failed to create isolated attempt ref: ${refRes.stderr.trim()}`)
    }
    const symRes = await runGit([
      '-C',
      input.workspacePath,
      'symbolic-ref',
      'HEAD',
      `refs/heads/${branch}`,
    ])
    if (symRes.code !== 0) {
      throw new Error(`Failed to set isolated HEAD: ${symRes.stderr.trim()}`)
    }

    const checkoutRes = await runGit([
      '-C',
      input.workspacePath,
      'checkout',
      '--force',
      '--quiet',
      branch,
    ])
    if (checkoutRes.code !== 0) {
      throw new Error(`Failed to checkout baseline commit: ${checkoutRes.stderr.trim()}`)
    }

    if (input.rejectEscapingSymlinks !== false) {
      await assertNoEscapingSymlinks(input.workspacePath)
    }

    return {
      workspacePath: input.workspacePath,
      branch,
      baseCommit: input.baseCommit,
      gitConfigSha256: sha256Hex(config),
    }
  } catch (error) {
    await removeIsolatedDirectory(input.workspacePath).catch(() => {})
    throw error
  }
}

/**
 * Verifies that an isolated worktree's `.git` metadata has not been tampered with before running
 * any host-side Git inspection or handoff commands. Fails closed on any deviation.
 */
export async function verifyIsolatedWorktreeGitIntegrity(
  workspacePath: string,
  expectedConfigSha256 = ISOLATED_GIT_CONFIG_SHA256,
): Promise<void> {
  const dotGit = path.join(workspacePath, '.git')
  const gitInfo = await lstat(dotGit).catch(() => null)
  if (!gitInfo || gitInfo.isSymbolicLink() || !gitInfo.isDirectory()) {
    throw new Error('Isolated worktree .git integrity check failed: .git is not a real directory.')
  }

  const configPath = path.join(dotGit, 'config')
  const configInfo = await lstat(configPath).catch(() => null)
  if (!configInfo || configInfo.isSymbolicLink() || !configInfo.isFile()) {
    throw new Error(
      'Isolated worktree .git integrity check failed: .git/config is missing or replaced.',
    )
  }
  const config = await readFile(configPath, 'utf8')
  const actualSha = sha256Hex(withoutBranchNotes(config))
  if (actualSha !== expectedConfigSha256) {
    throw new Error(
      'Isolated worktree .git integrity check failed: .git/config digest does not match expected locked config.',
    )
  }

  const hooksDir = path.join(dotGit, 'hooks')
  const hooksInfo = await lstat(hooksDir).catch(() => null)
  if (!hooksInfo || hooksInfo.isSymbolicLink() || !hooksInfo.isDirectory()) {
    throw new Error(
      'Isolated worktree .git integrity check failed: .git/hooks is missing or replaced.',
    )
  }
  const hookEntries = await readdir(hooksDir)
  if (hookEntries.length > 0) {
    throw new Error(
      `Isolated worktree .git integrity check failed: unexpected files found in .git/hooks (${hookEntries.join(', ')}).`,
    )
  }

  const infoDir = path.join(dotGit, 'info')
  const infoDirStat = await lstat(infoDir).catch(() => null)
  if (!infoDirStat || infoDirStat.isSymbolicLink() || !infoDirStat.isDirectory()) {
    throw new Error(
      'Isolated worktree .git integrity check failed: .git/info is missing or replaced.',
    )
  }
  const infoEntries = await readdir(infoDir)
  if (infoEntries.length > 0) {
    throw new Error(
      `Isolated worktree .git integrity check failed: unexpected files found in .git/info (${infoEntries.join(', ')}).`,
    )
  }
}

/** The files that `git status --porcelain=v1 -z` lists, with their index and worktree states. */
function changedFiles(status: string) {
  const files: { name: string; state: string }[] = []
  const entries = status.split('\0').values()
  for (const entry of entries) {
    if (!entry) continue
    files.push({ name: entry.slice(3), state: entry.slice(0, 2) })
    // One that was renamed or copied is followed by the name it comes from.
    if (/^.?[RC]/.test(entry)) entries.next()
  }
  return files
}

// File names and HEAD alone do not identify what the member agreed to discard. Include staged
// blobs as well: a second "git add" can change the index while leaving the working bytes intact.
async function contentDigest(
  workspace: string,
  status: GitExecResult,
  files: ReturnType<typeof changedFiles>,
  inspection: TeamWorktreeInspection,
  localHistory: string[],
): Promise<string | undefined> {
  if (status.stderr || status.stdout.includes('\uFFFD')) return
  const digest = createHash('sha256').update(
    JSON.stringify([inspection, status.stdout, localHistory]),
  )
  if (files.some(({ state }) => /^[A-Z]/.test(state))) {
    const index = await runGit([
      '-c',
      `safe.directory=${workspace}`,
      '-C',
      workspace,
      'diff',
      '--cached',
      '--raw',
      '-z',
      '--no-abbrev',
      '--no-renames',
      '--ignore-submodules=all',
      'HEAD',
    ])
    if (index.code || index.stderr || index.stdout.includes('\uFFFD')) return
    digest.update(JSON.stringify(index.stdout))
  }
  for (const { name, state } of files) {
    if (state.includes('U') || state === 'AA' || state === 'DD') return
    const file = path.resolve(workspace, name)
    if (path.relative(workspace, file) !== name || name.startsWith('../')) return
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && state.includes('D')) return null
      throw error
    })
    if (!info) {
      digest.update('deleted')
      continue
    }
    // Never read through a link in the checkout. A link's own contents are its target name.
    if ((await realpath(path.dirname(file))) !== path.dirname(file)) return
    if (info.isSymbolicLink()) {
      digest.update('link').update(sha256Hex(await readlink(file, { encoding: 'buffer' })))
      continue
    }
    if (!info.isFile()) return
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
      const after = await handle.stat()
      if (after.ino !== info.ino || after.ctimeMs !== info.ctimeMs || after.size !== info.size)
        return
      // Locking a departed member's copy takes away write permission, not the executable bit.
      digest.update(String(info.mode & 0o111)).update(hash.digest())
    } finally {
      await handle.close()
    }
  }
  return digest.digest('hex')
}

/** A missing parent may be an offline volume. Confirm absence in the parent itself. */
export async function missingDirectory(folder: string): Promise<boolean> {
  const info = await lstat(folder).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    const parent = path.dirname(folder)
    if (!(await lstat(parent)).isDirectory()) throw error
    if ((await readdir(parent)).includes(path.basename(folder))) throw error
    return null
  })
  if (info && !info.isDirectory()) throw new Error('Expected a real worktree directory.')
  return !info
}

async function readStatus(
  workspacePath: string,
  expectedConfigSha256: string | undefined,
  includeIgnored: boolean,
) {
  // Always verify .git integrity before executing any Git command on the host.
  await verifyIsolatedWorktreeGitIntegrity(workspacePath, expectedConfigSha256)

  const canonicalWorkspace = await realpath(workspacePath).catch(() => workspacePath)
  const safeDirArgs = ['-c', `safe.directory=${canonicalWorkspace}`]
  const statusRes = await runGit([
    ...safeDirArgs,
    '-C',
    canonicalWorkspace,
    'status',
    '--porcelain=v1',
    // Without it, a name with a space or letters outside ASCII comes in quotes and escapes.
    '-z',
    '-uall',
    // Cleanup removes ignored files too. With -uall, list their individual paths even
    // inside ignored directories so the digest covers edits as well as additions.
    ...(includeIgnored ? ['--ignored=traditional'] : []),
    // Only the worktree itself is looked at. As a setting this would give way to `.gitmodules`.
    '--ignore-submodules=all',
  ])
  if (statusRes.code !== 0) {
    throw new Error(`Failed to inspect isolated worktree status: ${statusRes.stderr.trim()}`)
  }
  const files = changedFiles(statusRes.stdout)
  return { canonicalWorkspace, safeDirArgs, statusRes, files }
}

/** At completion .git was read-only. The result needs names, not a digest of all build outputs. */
export async function runChangedFiles(
  workspacePath: string,
  expectedConfigSha256: string,
): Promise<string[] | null> {
  if (await missingDirectory(workspacePath)) return null
  const { statusRes, files } = await readStatus(workspacePath, expectedConfigSha256, false)
  // A warning can mean Git skipped an unreadable directory.
  if (statusRes.stderr || statusRes.stdout.includes('\uFFFD')) return null
  return files.map(({ name }) => name)
}

/** Inspects a preserved isolated worktree for uncommitted files and unpushed commits. */
export async function inspectIsolatedWorktree(input: {
  runId: string
  workspacePath: string
  branch: string
  baseCommit: string
  expectedConfigSha256?: string
}): Promise<TeamWorktreeInspection> {
  if (await missingDirectory(input.workspacePath)) {
    return {
      runId: input.runId,
      branch: input.branch,
      baseCommit: input.baseCommit,
      exists: false,
      dirtyFiles: [],
      aheadCommits: 0,
      headCommit: null,
    }
  }

  const { canonicalWorkspace, safeDirArgs, statusRes, files } = await readStatus(
    input.workspacePath,
    input.expectedConfigSha256,
    true,
  )
  const read = async (...args: string[]) => {
    const result = await runGit([...safeDirArgs, '-C', canonicalWorkspace, ...args])
    if (result.code || result.stderr)
      throw new Error(`Could not inspect worktree with git ${args[0]}`)
    return result.stdout
  }
  // Keep the full file list for the digest. Git can count an ignored folder as a unit
  // without descending into it again, even when it contains thousands of files.
  const ignored = files.filter(({ state }) => state === '!!')
  let ignoredFiles = ignored.length
  if (ignored.some(({ name }) => name.includes('/'))) {
    const entries = await read(
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
    )
    ignoredFiles = entries.split('\0').filter(Boolean).length
    if (!ignoredFiles) throw new Error('The ignored files changed during inspection')
  }
  // Each attempt has its own repository. HEAD alone misses commits left on other branches.
  // Keep the IDs, including older stash entries, so even same-count replacements invalidate consent.
  const other = await read('rev-list', '--branches', '--not', '--remotes', 'HEAD', input.baseCommit)
  const stashes = await read('stash', 'list', '--format=%H')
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
  const headRes = await runGit([
    ...safeDirArgs,
    '-C',
    canonicalWorkspace,
    'rev-parse',
    '--verify',
    'HEAD^{commit}',
  ])
  if (headRes.code !== 0) {
    throw new Error(`Failed to inspect isolated worktree HEAD: ${headRes.stderr.trim()}`)
  }
  const inspection: TeamWorktreeInspection = {
    runId: input.runId,
    branch: input.branch,
    baseCommit: input.baseCommit,
    exists: true,
    dirtyFiles: files.filter(({ state }) => state !== '!!').map(({ name }) => name),
    ignoredFiles,
    otherCommits: other.split('\n').filter(Boolean).length,
    stashCount: stashes.split('\n').filter(Boolean).length,
    aheadCommits,
    headCommit: headRes.stdout.trim(),
  }
  inspection.contentDigest = await contentDigest(canonicalWorkspace, statusRes, files, inspection, [
    other,
    stashes,
  ]).catch(() => undefined)
  return inspection
}
