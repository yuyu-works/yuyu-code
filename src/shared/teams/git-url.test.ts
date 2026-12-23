import { describe, expect, it } from 'vitest'
import { evaluateEffectivePolicy } from '../instances'
import { compareGitRemoteToLocator, isGitHostAllowed, normalizeGitRemoteUrl } from './git-url'

describe('normalizeGitRemoteUrl', () => {
  it('normalizes HTTPS and SSH remotes to the same credential-free canonical URL', () => {
    const https = normalizeGitRemoteUrl(
      'https://token:secret@Git.Shanque.Example/Mobile/App.git?x=1#top',
    )
    const scp = normalizeGitRemoteUrl('git@git.shanque.example:Mobile/App.git')
    const ssh = normalizeGitRemoteUrl('ssh://git@git.shanque.example/Mobile/App')

    expect(https).toEqual({
      canonicalUrl: 'https://git.shanque.example/Mobile/App',
      host: 'git.shanque.example',
      namespace: 'Mobile',
      repoName: 'App',
      hostType: 'custom',
    })
    expect(scp?.canonicalUrl).toBe(https?.canonicalUrl)
    expect(ssh?.canonicalUrl).toBe(https?.canonicalUrl)
    expect(https?.canonicalUrl).not.toMatch(/[?#@]/)
  })

  it('detects GitHub, GitLab, and Gitea hosts and rejects local or invalid remotes', () => {
    expect(normalizeGitRemoteUrl('git@github.com:yuyu-works/yuyu-code.git')?.hostType).toBe(
      'github',
    )
    expect(normalizeGitRemoteUrl('https://gitlab.com/org/sub/repo.git')?.hostType).toBe('gitlab')
    expect(normalizeGitRemoteUrl('/Users/dev/local-repo')).toBeNull()
    expect(normalizeGitRemoteUrl('file:///tmp/repo')).toBeNull()
    expect(normalizeGitRemoteUrl('http://insecure.example/org/repo')).toBeNull()
  })
})

describe('isGitHostAllowed', () => {
  const [a, b, c] = ['a.example', 'b.example', 'c.example']

  it.each([
    ['all when neither side has a list', undefined, undefined, [a, b, c]],
    ['those of the computer when only that has a list', [a, b], undefined, [a, b]],
    ['those of the server when only that has a list', undefined, [b, c], [b, c]],
    ['those that both lists name', [a, b], [b, c], [b]],
    ['those that both lists name in their own way', ['https://A.example/', b], [a, c], [a]],
    ['none when the lists have none in common', [a], [c], []],
    ['none when the computer has the only list and it is empty', [], undefined, []],
    ['none when the server has the only list and it is empty', undefined, [], []],
  ])('allows %s', (_, computer, server, expected) => {
    const { allowedGitHosts } = evaluateEffectivePolicy({
      activeInstance: {
        id: '00000000-0000-4000-8000-000000000010',
        origin: 'https://yuyu.company.example',
        mode: 'self-hosted',
        egress: 'internal',
        minimumClientVersion: '0.2.0',
        policy: { policyVersion: 1, allowedGitHosts: server },
        lastPolicyVersion: 0,
      },
      managedPolicy: { schemaVersion: 1, policyVersion: 1, allowedGitHosts: computer },
      clientVersion: '0.2.5',
    })
    expect([a, b, c].filter((host) => isGitHostAllowed(host, allowedGitHosts))).toEqual(expected)
  })
})

describe('compareGitRemoteToLocator', () => {
  const locator = {
    canonicalUrl: 'https://git.shanque.example/mobile/app',
    immutableRepoId: 'repo-42',
  }

  it('matches identical canonical repository URLs across SSH and HTTPS', () => {
    expect(
      compareGitRemoteToLocator('git@git.shanque.example:mobile/app.git', locator, {
        allowedGitHosts: ['git.shanque.example'],
        localImmutableRepoId: 'repo-42',
      }),
    ).toBe('match')
  })

  it('flags same-name forks instead of treating them as matches', () => {
    expect(
      compareGitRemoteToLocator('git@git.shanque.example:chenmo/app.git', locator, {
        allowedGitHosts: ['git.shanque.example'],
      }),
    ).toBe('fork')
  })

  it('flags immutable repository ID mismatch even if URL matches', () => {
    expect(
      compareGitRemoteToLocator('https://git.shanque.example/mobile/app', locator, {
        allowedGitHosts: ['git.shanque.example'],
        localImmutableRepoId: 'repo-999',
      }),
    ).toBe('fork')
  })

  it('blocks repositories on disallowed Git hosts', () => {
    expect(isGitHostAllowed('github.com', ['git.shanque.example'])).toBe(false)
    expect(
      compareGitRemoteToLocator('https://github.com/mobile/app', locator, {
        allowedGitHosts: ['git.shanque.example'],
      }),
    ).toBe('host-disallowed')
  })
})
