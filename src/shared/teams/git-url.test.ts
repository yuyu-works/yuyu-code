import { describe, expect, it } from 'vitest'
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
