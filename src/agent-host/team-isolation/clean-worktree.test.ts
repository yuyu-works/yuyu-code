import { describe, expect, it } from 'vitest'
import {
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
})
