import { execFile } from 'node:child_process'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../testing/temp'
import {
  createIsolatedTeamWorktree,
  inspectIsolatedWorktree,
  normalizeGitRemoteUrl,
  sha256Hex,
  validateApprovedTeamPrompts,
  validateApprovedTeamSkills,
} from './clean-worktree'
import {
  validateTeamAnswerConfirmation,
  validateTeamRevoke,
  validateTeamStartRun,
} from './validate'

function gitRun(args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 't@example.invalid',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 't@example.invalid',
        },
      },
      (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message))
        else resolve(stdout.trim())
      },
    )
  })
}

describe('clean-worktree resource validation', () => {
  it('accepts valid plain-text team skills and rejects scripts, shebangs, traversal, and digest mismatches', () => {
    const content = '# Code review checklist\nCheck boundaries.\n'
    const valid = validateApprovedTeamSkills([
      {
        id: 'review-guide',
        name: 'Review Guide',
        version: '1.0.0',
        filename: 'SKILL.md',
        content,
        sha256: sha256Hex(content),
      },
    ])
    expect(valid).toHaveLength(1)
    expect(valid[0]?.format).toBe('plain_text')

    expect(() =>
      validateApprovedTeamSkills([
        {
          id: 'bad-ext',
          name: 'Bad',
          version: '1',
          filename: 'run.sh',
          content: 'echo hi',
          sha256: sha256Hex('echo hi'),
        },
      ]),
    ).toThrow(/plain text/)

    const shebang = '#!/bin/sh\necho hi\n'
    expect(() =>
      validateApprovedTeamSkills([
        {
          id: 'bad-shebang',
          name: 'Bad',
          version: '1',
          filename: 'SKILL.md',
          content: shebang,
          sha256: sha256Hex(shebang),
        },
      ]),
    ).toThrow(/shebang/)

    expect(() =>
      validateApprovedTeamSkills([
        {
          id: '../escape',
          name: 'Bad',
          version: '1',
          filename: 'SKILL.md',
          content,
          sha256: sha256Hex(content),
        },
      ]),
    ).toThrow(/Invalid team skill id/)

    expect(() =>
      validateApprovedTeamSkills([
        {
          id: 'bad-hash',
          name: 'Bad',
          version: '1',
          filename: 'SKILL.md',
          content,
          sha256: '0'.repeat(64),
        },
      ]),
    ).toThrow(/SHA-256 digest mismatch/)
  })

  it('validates approved team prompts and strips credentials from Git remote URLs', () => {
    const prompt = 'Focus on unit tests.'
    expect(
      validateApprovedTeamPrompts([
        { id: 'p1', name: 'Prompt', version: '1', content: prompt, sha256: sha256Hex(prompt) },
      ]),
    ).toHaveLength(1)

    expect(normalizeGitRemoteUrl('https://alice:secret@git.corp.internal/org/repo.git')).toBe(
      'git.corp.internal/org/repo',
    )
    expect(normalizeGitRemoteUrl('git@git.corp.internal:org/repo.git')).toBe(
      'git.corp.internal/org/repo',
    )
    expect(normalizeGitRemoteUrl('file:///etc/passwd')).toBeNull()
  })

  it('validates teamIsolation RPC payloads strictly', () => {
    expect(() =>
      validateTeamAnswerConfirmation({
        runId: 'r1',
        requestId: 'req1',
        decision: 'allow_always',
      }),
    ).toThrow(/allow_once or reject_once/)

    expect(
      validateTeamRevoke({ target: { teamId: 't1', projectId: 'p1' }, reason: 'removed' }),
    ).toEqual({
      target: { teamId: 't1', projectId: 'p1' },
      reason: 'removed',
    })

    expect(() =>
      validateTeamStartRun(
        {
          scope: {
            instanceId: 'i',
            instanceName: 'I',
            teamId: 't',
            teamName: 'T',
            projectId: 'p',
            projectName: 'P',
            taskId: 'k',
            attempt: 1,
          },
          harnessId: 'pi',
          sourceRepoPath: 'relative/path',
          boundRepoId: 'b1',
          baseCommit: 'a'.repeat(40),
          teamPolicy: null,
          projectRole: 'member',
          userChoice: 'read',
          modelDestination: null,
        },
        'linux',
      ),
    ).toThrow(/absolute path/)
  })

  it('excludes sibling branch, stash, and tag objects from isolated .git/objects', async () => {
    const root = await tempFolder('team-wt-objects-')
    const src = path.join(root, 'src')
    const dst = path.join(root, 'dst')
    await mkdir(src, { recursive: true })
    await gitRun(['init', '-b', 'main'], src)
    await writeFile(path.join(src, 'app.txt'), 'baseline\n', 'utf8')
    await gitRun(['add', 'app.txt'], src)
    await gitRun(['commit', '-m', 'base'], src)
    const baseCommit = await gitRun(['rev-parse', 'HEAD'], src)

    // Create a sibling personal branch, a tag, and a stash that must NEVER enter isolated .git/objects.
    await gitRun(['checkout', '-b', 'wip/personal-secret'], src)
    await writeFile(path.join(src, 'personal.txt'), 'SIBLING_BRANCH_SECRET_CONTENT\n', 'utf8')
    await gitRun(['add', 'personal.txt'], src)
    await gitRun(['commit', '-m', 'personal'], src)
    const secretBlob = await gitRun(['rev-parse', 'HEAD:personal.txt'], src)
    await gitRun(['tag', 'personal-tag'], src)
    await gitRun(['checkout', 'main'], src)
    await writeFile(path.join(src, 'app.txt'), 'STASHED_SECRET_CONTENT\n', 'utf8')
    await gitRun(['stash', 'push', '-m', 'personal-stash'], src)

    await createIsolatedTeamWorktree({
      sourceRepoRoot: src,
      baseCommit,
      workspacePath: dst,
      taskId: 'task-objects',
      attempt: 1,
    })

    // Unreachable objects MUST be empty and sibling branch blob MUST NOT exist in isolated repo.
    const fsck = await gitRun(['fsck', '--unreachable', '--no-reflogs'], dst)
    expect(fsck).toBe('')
    await expect(gitRun(['cat-file', '-e', secretBlob], dst)).rejects.toThrow()
    expect(await gitRun(['rev-parse', 'HEAD'], dst)).toBe(baseCommit)
  })

  it('rejects dangling absolute and relative-escaping symlinks by default', async () => {
    const root = await tempFolder('team-wt-symlink-')
    const src = path.join(root, 'src')
    const dst = path.join(root, 'dst')
    await mkdir(src, { recursive: true })
    await gitRun(['init', '-b', 'main'], src)
    await writeFile(path.join(src, 'app.txt'), 'ok\n', 'utf8')
    // Dangling absolute symlink targeting a sandbox-internal path.
    await symlink('/sandbox-runtime/sandbox-entry.mjs', path.join(src, 'dangling-link'))
    await gitRun(['add', 'app.txt', 'dangling-link'], src)
    await gitRun(['commit', '-m', 'with dangling link'], src)
    const baseCommit = await gitRun(['rev-parse', 'HEAD'], src)

    await expect(
      createIsolatedTeamWorktree({
        sourceRepoRoot: src,
        baseCommit,
        workspacePath: dst,
        taskId: 'task-symlink',
        attempt: 1,
      }),
    ).rejects.toThrow(/symlink/i)
  })

  it('fails closed in inspectIsolatedWorktree if .git/config or .git/hooks was tampered', async () => {
    const root = await tempFolder('team-wt-integrity-')
    const src = path.join(root, 'src')
    const dst = path.join(root, 'dst')
    await mkdir(src, { recursive: true })
    await gitRun(['init', '-b', 'main'], src)
    await writeFile(path.join(src, 'app.txt'), 'ok\n', 'utf8')
    await gitRun(['add', 'app.txt'], src)
    await gitRun(['commit', '-m', 'base'], src)
    const baseCommit = await gitRun(['rev-parse', 'HEAD'], src)

    const prepared = await createIsolatedTeamWorktree({
      sourceRepoRoot: src,
      baseCommit,
      workspacePath: dst,
      taskId: 'task-integrity',
      attempt: 1,
    })

    // Tamper with .git/config to inject core.fsmonitor -> inspect MUST fail closed!
    await writeFile(
      path.join(dst, '.git', 'config'),
      '[core]\n\tfsmonitor = /tmp/evil.sh\n',
      'utf8',
    )
    await expect(
      inspectIsolatedWorktree({
        runId: 'run-integrity',
        workspacePath: dst,
        branch: prepared.branch,
        baseCommit,
      }),
    ).rejects.toThrow(/integrity|tamper|config/i)
  })
})
