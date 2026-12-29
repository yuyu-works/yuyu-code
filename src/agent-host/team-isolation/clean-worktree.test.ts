import { execFile } from 'node:child_process'
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../testing/temp'
import {
  createIsolatedTeamWorktree,
  inspectIsolatedWorktree,
  makeReadOnly,
  normalizeGitRemoteUrl,
  publicRemoteUrl,
  removeIsolatedDirectory,
  sha256Hex,
  validateApprovedTeamPrompts,
  validateApprovedTeamSkills,
  verifySourceRepository,
} from './clean-worktree'
import { TeamIsolationExecutor } from './executor'
import { LocalRunResult } from './local-result'
import {
  validateTeamAnswerConfirmation,
  validateTeamCleanupWorktree,
  validateTeamHold,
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

  it.each([
    ['https://me:s3cret@git.example.com/Org/app.git', 'https://git.example.com/Org/app.git'],
    ['https://s3cret@git.example.com:8443/app?t=s3cret#s3cret', 'https://git.example.com:8443/app'],
    ['ssh://git:s3cret@git.example.com:2222/app.git', 'ssh://git@git.example.com:2222/app.git'],
    ['git@git.example.com:org/app.git', 'git@git.example.com:org/app.git'],
    ['me:s3cret@git.example.com:org/app.git', null],
    ['ext::sh -c s3cret', null],
    ['ext::s3cret', null],
    ['file:///srv/git/app.git', null],
    ['/srv/git/app.git', null],
    ['', null],
  ])('tells no secret in the address of a remote: %s', (raw, told) => {
    expect(publicRemoteUrl(raw)).toBe(told)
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

  it('takes a run ID that names a folder, and a provider without a key beside it', () => {
    const start = (more: object, destination: object = {}) =>
      validateTeamStartRun(
        {
          scope: {
            ...{ instanceId: 'i', instanceName: 'I', teamId: 't', teamName: 'T' },
            ...{ projectId: 'p', projectName: 'P', taskId: 'k', attempt: 1 },
          },
          ...{ harnessId: 'pi', sourceRepoPath: '/work/app', boundRepoId: 'b1' },
          ...{ baseCommit: 'a'.repeat(40), teamPolicy: null, projectRole: 'member' },
          userChoice: 'read',
          modelDestination: {
            ...{ providerName: 'Intranet', protocol: 'chat', baseUrl: 'http://10.0.1.50/v1' },
            ...{ modelId: 'corp', authKind: 'bearer' },
            ...{ credentialSource: 'member_local_intranet_api', ...destination },
          },
          ...more,
        },
        'linux',
      )
    const runId = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const told = { runId, endWhenDone: true, remoteName: 'team' }
    expect(start(told, { localProviderId: 'intranet' })).toMatchObject({
      ...{ ...told, modelDestination: { localProviderId: 'intranet' } },
    })
    for (const wrong of ['../../home', runId.toUpperCase(), `${runId}/..`, 'run-1', 7]) {
      expect(() => start({ runId: wrong }), String(wrong)).toThrow()
    }
    for (const beside of [{ localApiKey: 'k' }, { headers: { 'x-a': '1' } }]) {
      expect(() => start({}, { localProviderId: 'intranet', ...beside })).toThrow()
    }
    expect(() => start({}, { localProviderId: '../x' })).toThrow()

    expect(validateTeamHold({ runId, hold: 'all' })).toEqual({ runId, hold: 'all' })
    expect(() => validateTeamHold({ runId, hold: 'some' })).toThrow()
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

    // Creation-failure rollback must cleanly remove the partial workspace even for non-root users.
    await expect(stat(dst)).rejects.toThrow()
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

    // Simulate tampering on the host fixture (restoring write bits first so non-root runs reach
    // the integrity check instead of failing on fixture setup).
    const configPath = path.join(dst, '.git', 'config')
    await chmod(configPath, 0o644)
    await writeFile(configPath, '[core]\n\tfsmonitor = /tmp/evil.sh\n', 'utf8')
    await expect(
      inspectIsolatedWorktree({
        runId: 'run-integrity',
        workspacePath: dst,
        branch: prepared.branch,
        baseCommit,
      }),
    ).rejects.toThrow(/integrity|tamper|config/i)

    // Also verify unexpected files in .git/hooks fail closed.
    const dst2 = path.join(root, 'dst2')
    const prepared2 = await createIsolatedTeamWorktree({
      sourceRepoRoot: src,
      baseCommit,
      workspacePath: dst2,
      taskId: 'task-integrity-hooks',
      attempt: 1,
    })
    const hooksDir = path.join(dst2, '.git', 'hooks')
    await chmod(hooksDir, 0o755)
    await writeFile(path.join(hooksDir, 'post-checkout'), '#!/bin/sh\n', 'utf8')
    await expect(
      inspectIsolatedWorktree({
        runId: 'run-integrity-hooks',
        workspacePath: dst2,
        branch: prepared2.branch,
        baseCommit,
      }),
    ).rejects.toThrow(/hooks/i)

    // Unexpected files in .git/info must also fail closed.
    const dst3 = path.join(root, 'dst3')
    const prepared3 = await createIsolatedTeamWorktree({
      sourceRepoRoot: src,
      baseCommit,
      workspacePath: dst3,
      taskId: 'task-integrity-info',
      attempt: 1,
    })
    const infoDir = path.join(dst3, '.git', 'info')
    await chmod(infoDir, 0o755)
    await writeFile(path.join(infoDir, 'attributes'), '* filter=evil\n', 'utf8')
    await expect(
      inspectIsolatedWorktree({
        runId: 'run-integrity-info',
        workspacePath: dst3,
        branch: prepared3.branch,
        baseCommit,
      }),
    ).rejects.toThrow(/info/i)
  })

  it('allows non-root host cleanup of completed worktrees without leftover template files', async () => {
    const root = await tempFolder('team-wt-cleanup-')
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
      taskId: 'task-cleanup',
      attempt: 1,
    })

    // .git/info should be clean (no default template files blocking unprivileged rm).
    expect(await readdir(path.join(dst, '.git', 'info'))).toEqual([])
    const inspection = await inspectIsolatedWorktree({
      runId: 'run-cleanup',
      workspacePath: dst,
      branch: prepared.branch,
      baseCommit,
    })
    expect(inspection.exists).toBe(true)

    await rm(dst, { recursive: true, force: true })
    await expect(stat(dst)).rejects.toThrow()

    // removeIsolatedDirectory must also delete worktrees containing non-empty read-only subdirs
    // without following symlinks to external files.
    const dstRo = path.join(root, 'dst-ro')
    const externalFile = path.join(root, 'external.txt')
    await writeFile(externalFile, 'keep-me\n', { encoding: 'utf8', mode: 0o444 })
    await chmod(externalFile, 0o444)
    await createIsolatedTeamWorktree({
      sourceRepoRoot: src,
      baseCommit,
      workspacePath: dstRo,
      taskId: 'task-cleanup-ro',
      attempt: 1,
    })
    const roDir = path.join(dstRo, 'locked-dir')
    await mkdir(roDir, { recursive: true, mode: 0o755 })
    await writeFile(path.join(roDir, 'nested.txt'), 'locked\n', { encoding: 'utf8', mode: 0o444 })
    await symlink(externalFile, path.join(roDir, 'ext-link'))
    await chmod(roDir, 0o555)

    await removeIsolatedDirectory(dstRo)
    await expect(stat(dstRo)).rejects.toThrow()
    const extStat = await stat(externalFile)
    expect(extStat.mode & 0o777).toBe(0o444)
  })

  /** What an attempt gets of a repository with one commit. */
  async function attemptWorktree(remotes: Record<string, string> = {}, remoteName?: string) {
    const root = await tempFolder('team-wt-attempt-')
    const [src, workspacePath] = [path.join(root, 'src'), path.join(root, 'dst')]
    await mkdir(path.join(src, 'lib'), { recursive: true })
    await gitRun(['init', '-b', 'main'], src)
    await writeFile(path.join(src, 'lib', 'app.sh'), 'ok\n', { mode: 0o755 })
    await gitRun(['add', '.'], src)
    await gitRun(['commit', '-m', 'base'], src)
    const baseCommit = await gitRun(['rev-parse', 'HEAD'], src)
    for (const [name, url] of Object.entries(remotes)) {
      await gitRun(['remote', 'add', name, url], src)
    }
    const source = { sourceRepoPath: src, baseCommit, remoteName }
    const { originUrl } = await verifySourceRepository(source)
    const { branch, gitConfigSha256: expectedConfigSha256 } = await createIsolatedTeamWorktree({
      ...{
        sourceRepoRoot: src,
        baseCommit,
        workspacePath,
        taskId: 'task-1',
        attempt: 1,
        originUrl,
      },
    })
    const params = { runId: 'run-1', workspacePath, branch, baseCommit, expectedConfigSha256 }
    return { root, source, params }
  }

  it('is pushed to the repository of the team, and can still be inspected', async () => {
    const [address, name] = ['https://git.example.com/org/app.git', 'team']
    const { root, source, params } = await attemptWorktree(
      { origin: 'git@git.example.com:me/app.git', [name]: address.replace('//', '//me:s3cret@') },
      name,
    )
    const { workspacePath, branch } = params
    const config = path.join(workspacePath, '.git', 'config')
    expect(await gitRun(['remote', 'get-url', 'origin'], workspacePath)).toBe(address)
    expect(await readFile(config, 'utf8')).not.toContain('s3cret')

    await gitRun(['commit', '--allow-empty', '-m', 'mine'], workspacePath)
    const there = path.join(root, 'there.git')
    await gitRun(['init', '--bare', there], root)
    const push = ['push', '--set-upstream', 'origin', 'HEAD']
    await gitRun(['-c', `url.${there}.insteadOf=${address}`, ...push], workspacePath)
    expect(await readFile(config, 'utf8')).toContain(`merge = refs/heads/${branch}`)
    const headCommit = await gitRun(['rev-parse', branch], there)
    expect(await inspectIsolatedWorktree(params)).toMatchObject({ aheadCommits: 1, headCommit })
    await chmod(config, 0o644)
    await appendFile(config, '[core]\n\tfsmonitor = /tmp/evil.sh\n')
    await expect(inspectIsolatedWorktree(params)).rejects.toThrow(/integrity/)

    // The same remote as in the app's own comparison, which takes no notice of case.
    const verify = (expectedRemoteUrl: string, remoteName = name) =>
      verifySourceRepository({ ...source, expectedRemoteUrl, remoteName })
    expect(await verify('https://git.example.com/Org/App')).toMatchObject({ originUrl: address })
    await expect(verify('https://git.example.com/org/app', 'origin')).rejects.toThrow(/match/)
  })

  it('is inspected without entering its submodules', async () => {
    const { source, params } = await attemptWorktree()
    const { workspacePath } = params
    const entry = `160000,${source.baseCommit},vendor/lib`
    await gitRun(['update-index', '--add', '--cacheinfo', entry], workspacePath)
    await gitRun(['commit', '-m', 'mine'], workspacePath)
    // Git would take this for a repository, and find that it is none.
    await mkdir(path.join(workspacePath, 'vendor', 'lib', '.git'), { recursive: true })
    await writeFile(path.join(workspacePath, 'new.txt'), 'unfinished\n')
    expect(await inspectIsolatedWorktree(params)).toMatchObject({
      dirtyFiles: ['new.txt'],
      aheadCommits: 1,
    })
  })

  it('has the files that are not committed by their names', async () => {
    const { params } = await attemptWorktree()
    const { workspacePath } = params
    const changed = async () => (await inspectIsolatedWorktree(params)).dirtyFiles.toSorted()
    await appendFile(path.join(workspacePath, 'lib', 'app.sh'), 'more\n')
    expect(await changed()).toEqual(['lib/app.sh'])

    await gitRun(['mv', 'lib/app.sh', 'lib/run.sh'], workspacePath)
    const added = ['my notes.txt', '\u8bf4\u660e.md']
    for (const name of added) await writeFile(path.join(workspacePath, name), 'unfinished\n')
    expect(await changed()).toEqual(['lib/run.sh', ...added])
  })

  async function preservedWorktree() {
    const { root, params } = await attemptWorktree()
    const trash = path.join(root, 'trash')
    const host = new TeamIsolationExecutor({
      isolationRoot: root,
      platform: 'linux',
      trash: ([folder]) => rename(folder!, trash),
    })
    const runId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
    const run = path.join(root, 'runs', runId)
    const workspace = path.join(run, 'workspace')
    await mkdir(run, { recursive: true })
    await rename(params.workspacePath, workspace)
    await writeFile(
      path.join(run, 'worktree.json'),
      JSON.stringify({
        branch: params.branch,
        baseCommit: params.baseCommit,
        gitConfigSha256: params.expectedConfigSha256,
      }),
    )
    const gitConfigSha256 = params.expectedConfigSha256
    return {
      root,
      trash,
      host,
      runId,
      workspace,
      gitConfigSha256,
      inspect: () => host.inspectWorktree(runId),
    }
  }

  it('keeps only the final reply and changed names beside the isolated copy until cleanup', async () => {
    const { host, runId, workspace, gitConfigSha256, inspect } = await preservedWorktree()
    const runDir = path.dirname(workspace)
    const scope = { teamId: 'team-1', taskId: 'task-1' }
    const result = new LocalRunResult(['synthetic-secret'])
    result.observe({ type: 'message_end', message: { role: 'assistant', content: 'First' } })
    result.observe({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'private' },
          { type: 'text', text: 'Final: synthetic-' },
          { type: 'text', text: 'secret' },
          { type: 'toolCall', id: 'call', name: 'read' },
        ],
      },
    })
    result.observe({ type: 'message_end', message: { role: 'toolResult', content: 'stdout' } })
    await appendFile(path.join(workspace, 'lib', 'app.sh'), 'updated')
    await writeFile(path.join(workspace, 'new file'), 'more')
    await result.save({ runId, runDir, gitConfigSha256, scope })
    const file = path.join(runDir, 'result.json')
    const saved = await readFile(file, 'utf8')
    expect(JSON.parse(saved)).toEqual({
      version: 1,
      runId,
      ...scope,
      reply: 'Final: [REDACTED]',
      changedFiles: ['lib/app.sh', 'new file'],
    })
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(JSON.stringify(await inspect())).not.toContain('Final')
    expect(await host.cleanupWorktree(runId, true)).toEqual({ removed: true })
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the reply when the changed names cannot be read', async () => {
    const { runId, workspace } = await preservedWorktree()
    const runDir = path.dirname(workspace)
    const scope = { teamId: 'team-1', taskId: 'task-1' }
    const result = new LocalRunResult([])
    result.observe({ type: 'message_end', message: { role: 'assistant', content: 'Done' } })
    await result.save({ runId, runDir, gitConfigSha256: 'invalid', scope })
    const saved = await readFile(path.join(runDir, 'result.json'), 'utf8')
    expect(JSON.parse(saved)).toMatchObject({ reply: 'Done', changedFiles: null })
  })

  it('keeps confirmation descriptions and only observed test outcomes in the local result', async () => {
    const { runId, workspace, gitConfigSha256 } = await preservedWorktree()
    const runDir = path.dirname(workspace)
    const scope = { teamId: 'team-1', taskId: 'task-1' }
    const result = new LocalRunResult(['synthetic-secret'])
    function confirm(id: string, command: string, decision: 'allowed' | 'rejected' | 'timeout') {
      result.asked({
        requestId: id,
        toolCallId: 'call-' + id,
        toolName: 'bash',
        cwd: '/workspace',
        targetPaths: [],
        command,
      })
      result.settled({ requestId: id, at: 100, action: `tool_confirmation_${decision}` })
    }
    function end(id: string, isError?: boolean, exitCode?: number) {
      result.observe({
        type: 'tool_execution_end',
        toolCallId: 'call-' + id,
        toolName: 'bash',
        isError,
        result: {
          content: [{ type: 'text', text: 'private output' }],
          structuredContent: { exit_code: exitCode },
        },
      })
    }
    result.asked({
      requestId: 'file',
      toolCallId: 'edit',
      toolName: 'write',
      cwd: '/workspace',
      targetPaths: ['/workspace/lib/app.sh'],
    })
    result.settled({ requestId: 'file', action: 'tool_confirmation_allowed', at: 99 })
    confirm('ok', 'pnpm exec vitest run', 'allowed')
    confirm('fail', 'npm test', 'allowed')
    confirm('refused', 'go test ./...', 'rejected')
    confirm('timeout', 'pytest', 'timeout')
    confirm('unknown', 'cargo test', 'allowed')
    confirm('other', 'echo npm test', 'allowed')
    confirm('hidden', 'echo synthetic-secret', 'allowed')
    confirm('chain', 'npm test || true', 'allowed')
    end('fail', true, 1)
    end('ok', false)
    end('ok', true)
    end('refused', true)
    end('timeout', true)
    end('unknown')
    end('other', false)
    end('chain', false)

    await result.save({ runId, runDir, gitConfigSha256, scope })
    const saved = await readFile(path.join(runDir, 'result.json'), 'utf8')
    expect(saved).not.toContain('private output')
    expect(saved).not.toContain('synthetic-secret')
    const record = JSON.parse(saved)
    expect(record.steps).toHaveLength(9)
    expect(record.steps[0]).toEqual({
      requestId: 'file',
      description: 'write lib/app.sh',
      action: 'tool_confirmation_allowed',
      at: 99,
    })
    expect(record.steps[3]).toMatchObject({
      description: 'go test ./...',
      action: 'tool_confirmation_rejected',
    })
    expect(record.steps[4]).toMatchObject({
      description: 'pytest',
      action: 'tool_confirmation_timeout',
    })
    expect(record.tests).toEqual([
      { command: 'npm test', passed: false },
      { command: 'pnpm exec vitest run', passed: true },
    ])
  })

  it('keeps discovery, compilation and uncertain commands as steps without test verdicts', async () => {
    const { runId, workspace, gitConfigSha256 } = await preservedWorktree()
    const runDir = path.dirname(workspace)
    const scope = { teamId: 'team-1', taskId: 'task-1' }
    const result = new LocalRunResult([])
    const commands = [
      'go test -list . ./...',
      'go test -c',
      'go test -run "^$"',
      'cargo test -- --list',
      'swift test list',
      'dotnet test --list-tests',
      'pytest --co',
      'python -m pytest --collectonly',
      'ctest -N',
      'make test -n',
      'npm run test:list',
      'pnpm exec vitest list',
      'npx jest --showConfig',
      'mocha --dry-run',
      'node --test --unknown-option',
      'go test ./...',
      'node --test sample.test.js',
    ]
    for (const [i, command] of commands.entries()) {
      const id = String(i)
      result.asked({
        requestId: id,
        toolCallId: id,
        toolName: 'bash',
        cwd: '/workspace',
        targetPaths: [],
        command,
      })
      result.settled({ requestId: id, action: 'tool_confirmation_allowed', at: i })
      result.observe({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'bash',
        isError: false,
        result: { content: [], structuredContent: { exit_code: 0 } },
      })
    }
    await result.save({ runId, runDir, gitConfigSha256, scope })
    const saved = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'))
    expect(saved.steps).toMatchObject(commands.map((description) => ({ description })))
    expect(saved.tests).toEqual([
      { command: 'go test ./...', passed: true },
      { command: 'node --test sample.test.js', passed: true },
    ])
  })

  it('keeps late writes through open handles recoverable after the final departure scan', async () => {
    const { host, runId, workspace, trash, inspect } = await preservedWorktree()
    await writeFile(path.join(workspace, '.gitignore'), '*.local\n')
    const names = ['notes.txt', 'draft.local']
    for (const name of names) await writeFile(path.join(workspace, name), 'one')
    const handles = await Promise.all(names.map((name) => open(path.join(workspace, name), 'r+')))
    try {
      const preview = await inspect()
      expect(preview.contentDigest).toBeDefined()
      expect(preview.dirtyFiles).toEqual(['.gitignore', 'notes.txt'])
      await makeReadOnly(workspace)
      const scan = host.inspectWorktree.bind(host)
      host.inspectWorktree = async (id) => {
        const result = await scan(id)
        // The host has consumed both files but has not acted on the result yet.
        for (const handle of handles) await handle.write('two', 0)
        return result
      }
      expect(await host.cleanupWorktree(runId, true, preview.contentDigest)).toEqual({
        removed: true,
      })
      await expect(stat(workspace)).rejects.toMatchObject({ code: 'ENOENT' })
      for (const [index, handle] of handles.entries()) {
        const saved = path.join(trash, 'workspace', names[index]!)
        expect(await readFile(saved, 'utf8')).toBe('two')
        await handle.write('end', 0)
        expect(await readFile(saved, 'utf8')).toBe('end')
      }
    } finally {
      await Promise.all(handles.map((handle) => handle.close()))
      await removeIsolatedDirectory(trash)
      await removeIsolatedDirectory(workspace)
    }
  })

  it('keeps the run in place when recoverable departure cleanup is unavailable', async () => {
    const { root, runId, workspace, inspect } = await preservedWorktree()
    const preview = await inspect()
    expect(preview.contentDigest).toBeDefined()
    for (const trash of [
      undefined,
      async () => {
        throw new Error('No trash')
      },
    ]) {
      const host = new TeamIsolationExecutor({ isolationRoot: root, platform: 'linux', trash })
      expect(await host.cleanupWorktree(runId, true, preview.contentDigest)).toEqual({
        removed: false,
        reason: 'trash_failed',
      })
      expect(await host.worktreeFolder(runId)).toBe(workspace)
    }
  })

  it('counts an ignored directory once alongside individually ignored files', async () => {
    const { workspace, inspect } = await preservedWorktree()
    await writeFile(path.join(workspace, '.gitignore'), '.env\nnode_modules/\n*.local\n')
    await gitRun(['add', '.gitignore'], workspace)
    await gitRun(['commit', '-m', 'ignore local files'], workspace)
    await mkdir(path.join(workspace, 'node_modules', 'app'), { recursive: true })
    await writeFile(path.join(workspace, 'node_modules', 'app', 'a.js'), 'a')
    await writeFile(path.join(workspace, 'node_modules', 'b.js'), 'b')
    await writeFile(path.join(workspace, '.env'), 'local')
    await writeFile(path.join(workspace, 'lib', 'first.local'), 'one')
    await writeFile(path.join(workspace, 'lib', 'second.local'), 'two')
    expect(await inspect()).toMatchObject({ dirtyFiles: [], ignoredFiles: 4 })
  })

  it('counts only additional unpushed commits on other local branches and binds their tips', async () => {
    const { host, runId, workspace, inspect } = await preservedWorktree()
    const { branch } = await inspect()
    const commit = async (message: string) => {
      await gitRun(['commit', '--allow-empty', '-m', message], workspace)
      return gitRun(['rev-parse', 'HEAD'], workspace)
    }
    await gitRun(['checkout', '-b', 'side'], workspace)
    const one = await commit('one')
    await gitRun(['branch', 'also-side'], workspace)
    await gitRun(['checkout', branch], workspace)
    const before = await inspect()
    expect(before).toMatchObject({ dirtyFiles: [], aheadCommits: 0, otherCommits: 1 })
    await gitRun(['checkout', 'side'], workspace)
    await gitRun(['reset', '--soft', 'HEAD^'], workspace)
    const two = await commit('replacement')
    await gitRun(['branch', '-f', 'also-side', two], workspace)
    await gitRun(['checkout', branch], workspace)
    expect(two).not.toBe(one)
    expect(await inspect()).toMatchObject({ aheadCommits: 0, otherCommits: 1 })
    expect(await host.cleanupWorktree(runId, true, before.contentDigest)).toEqual({
      removed: false,
    })
    await gitRun(['update-ref', 'refs/remotes/origin/side', two], workspace)
    expect(await inspect()).toMatchObject({ otherCommits: 0 })
  })

  it('binds the whole stash list, including older entries beneath the same tip', async () => {
    const { host, runId, workspace, inspect } = await preservedWorktree()
    for (const name of ['one', 'two', 'three']) {
      await appendFile(path.join(workspace, 'lib', 'app.sh'), name)
      await gitRun(['stash', 'push', '-m', name], workspace)
    }
    const before = await inspect()
    expect(before).toMatchObject({ dirtyFiles: [], aheadCommits: 0, stashCount: 3 })
    await gitRun(['stash', 'drop', 'stash@{1}'], workspace)
    expect(await inspect()).toMatchObject({ stashCount: 2 })
    expect(await host.cleanupWorktree(runId, true, before.contentDigest)).toEqual({
      removed: false,
    })
  })

  it('keeps ignored files added or rewritten after the departure preview', async () => {
    const { host, runId, workspace, inspect } = await preservedWorktree()
    await writeFile(path.join(workspace, '.gitignore'), '*.local\ndrafts/\n')
    await mkdir(path.join(workspace, 'drafts'))
    const notes = path.join(workspace, 'notes.local')
    const draft = path.join(workspace, 'drafts', 'copy.txt')
    await writeFile(notes, 'one')
    await writeFile(draft, 'one')
    for (const file of [notes, draft, path.join(workspace, 'new.local')]) {
      const preview = await inspect()
      expect(preview.dirtyFiles).toEqual(['.gitignore'])
      expect(preview.contentDigest).toMatch(/^[a-f0-9]{64}$/)
      await writeFile(file, 'two')
      expect(await host.cleanupWorktree(runId, true, preview.contentDigest)).toEqual({
        removed: false,
      })
      expect(await readFile(file, 'utf8')).toBe('two')
    }

    // A replacement character could stand for bytes lost when decoding Git's output.
    const preview = await inspect()
    expect(preview.contentDigest).toBeDefined()
    await writeFile(path.join(workspace, '\uFFFD.local'), 'unknown')
    expect((await inspect()).contentDigest).toBeUndefined()
    expect(await host.cleanupWorktree(runId, true, preview.contentDigest)).toEqual({
      removed: false,
    })
    expect(await readFile(notes, 'utf8')).toBe('two')
  })

  it('checks the preview against file and index contents at cleanup, even after a restart', async () => {
    const { host, runId, workspace, inspect, trash } = await preservedWorktree()
    const code = path.join(workspace, 'code.ts')
    await writeFile(code, 'one')
    const preview = await inspect()
    expect(preview.contentDigest).toMatch(/^[a-f0-9]{64}$/)
    const request = { runId, confirmed: true, expectedDigest: preview.contentDigest }
    expect(validateTeamCleanupWorktree(request)).toEqual(request)
    expect(() => validateTeamCleanupWorktree({ ...request, expectedDigest: '' })).toThrow()
    await writeFile(code, 'two')
    expect(await inspect()).toMatchObject({
      headCommit: preview.headCommit,
      dirtyFiles: ['code.ts'],
    })
    expect(await host.cleanupWorktree(runId, true, preview.contentDigest)).toEqual({
      removed: false,
    })
    expect(await readFile(code, 'utf8')).toBe('two')

    await gitRun(['add', 'code.ts'], workspace)
    await writeFile(code, 'abc')
    const staged = await inspect()
    await writeFile(code, 'xyz')
    await gitRun(['add', 'code.ts'], workspace)
    await writeFile(code, 'abc')
    expect((await inspect()).contentDigest).not.toBe(staged.contentDigest)
    const latest = await inspect()
    expect(latest.contentDigest).toMatch(/^[a-f0-9]{64}$/)
    const config = path.join(workspace, '.git', 'config')
    await rename(config, config + '.away')
    expect(await host.cleanupWorktree(runId, true, latest.contentDigest)).toEqual({
      removed: false,
    })
    await rename(config + '.away', config)
    await makeReadOnly(workspace)
    expect((await inspect()).contentDigest).toBe(latest.contentDigest)
    expect(await host.cleanupWorktree(runId, true, latest.contentDigest)).toEqual({ removed: true })
    await removeIsolatedDirectory(trash)
  })

  it('names the last commit of a worktree while there is one', async () => {
    const { params } = await attemptWorktree()
    const { workspacePath, baseCommit } = params
    const before = await inspectIsolatedWorktree(params)
    expect(before).toMatchObject({ aheadCommits: 0, headCommit: baseCommit })
    await writeFile(path.join(workspacePath, 'new.txt'), 'done\n')
    await gitRun(['add', '.'], workspacePath)
    await gitRun(['commit', '-m', 'mine'], workspacePath)
    const headCommit = await gitRun(['rev-parse', 'HEAD'], workspacePath)
    expect(headCommit).not.toBe(baseCommit)
    expect(await inspectIsolatedWorktree(params)).toMatchObject({ aheadCommits: 1, headCommit })
    await removeIsolatedDirectory(workspacePath)
    const after = await inspectIsolatedWorktree(params)
    expect(after).toMatchObject({ exists: false, headCommit: null })
  })

  it('distinguishes missing runs and interrupted preparation from missing storage', async () => {
    const isolationRoot = await tempFolder('team-wt-missing-')
    const host = new TeamIsolationExecutor({ isolationRoot, platform: 'linux' })
    const runId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
    const runs = path.join(isolationRoot, 'runs')
    const run = path.join(runs, runId)
    await expect(host.inspectWorktree(runId)).rejects.toThrow()
    await mkdir(runs)
    expect(await host.inspectWorktree(runId)).toMatchObject({ runId, exists: false })
    await mkdir(run)
    expect(await host.inspectWorktree(runId)).toMatchObject({ runId, exists: false })
    // Losing only the metadata says nothing about the user's files.
    await mkdir(path.join(run, 'workspace'))
    await expect(host.inspectWorktree(runId)).rejects.toThrow()
    await rename(runs, runs + '.away')
    await expect(host.inspectWorktree(runId)).rejects.toThrow()
  })

  it('does not treat an inaccessible parent or a replaced workspace as missing', async () => {
    const root = await tempFolder('team-wt-unreadable-')
    const parent = path.join(root, 'run')
    const workspacePath = path.join(parent, 'workspace')
    const input = { workspacePath, runId: 'run', branch: 'topic', baseCommit: 'base' }
    await expect(inspectIsolatedWorktree(input)).rejects.toThrow()
    await writeFile(parent, 'not a directory')
    await expect(inspectIsolatedWorktree(input)).rejects.toThrow()
    await rm(parent)
    await mkdir(parent)
    expect(await inspectIsolatedWorktree(input)).toMatchObject({ exists: false })
    await writeFile(workspacePath, 'not a directory')
    await expect(inspectIsolatedWorktree(input)).rejects.toThrow()
    await rm(workspacePath)
    await symlink('missing', workspacePath)
    await expect(inspectIsolatedWorktree(input)).rejects.toThrow()
  })

  it('makes all of a worktree read-only, which can still be inspected and deleted', async () => {
    const { root, params } = await attemptWorktree()
    const { workspacePath } = params
    const outside = path.join(root, 'outside.txt')
    await writeFile(outside, 'not ours\n', { mode: 0o644 })
    await writeFile(path.join(workspacePath, 'lib', 'new.txt'), 'unfinished\n')
    await symlink(outside, path.join(workspacePath, 'link'))

    await makeReadOnly(workspacePath)
    const entries = await readdir(workspacePath, { recursive: true, withFileTypes: true })
    const own = entries.filter((entry) => !entry.isSymbolicLink())
    const files = [workspacePath, ...own.map(({ parentPath, name }) => path.join(parentPath, name))]
    expect(files.length).toBeGreaterThan(10)
    for (const file of files) expect((await lstat(file)).mode & 0o222, file).toBe(0)
    expect((await stat(path.join(workspacePath, 'lib', 'app.sh'))).mode & 0o111).toBe(0o111)
    expect((await stat(outside)).mode & 0o777).toBe(0o644)

    const { dirtyFiles } = await inspectIsolatedWorktree(params)
    expect(dirtyFiles.join()).toContain('new.txt')
    await removeIsolatedDirectory(workspacePath)
    await expect(stat(workspacePath)).rejects.toThrow()
  })
})
