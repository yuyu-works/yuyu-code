import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { GitStatus, MergeBlocker, MergeOptions, PullRequest } from '@shared/git'
import { PortRequestError } from '@shared/port-rpc'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BranchPopover } from '@renderer/features/git/branch-popover'
import { GitDialogsHost } from '@renderer/features/git/git-dialogs'
import GitPane from '@renderer/features/git/pane/git-pane'
import { DEFAULT_MAXIMIZED_PREFS } from '@renderer/features/git/pane/maximized-prefs'
import { MaximizedPullRequest } from '@renderer/features/git/pane/maximized-pr'
import { PrFilesView } from '@renderer/features/git/pane/pr-files-view'
import { onHost } from '@renderer/lib/host-paths'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { setGitPaneTab, useGitStore } from '@renderer/stores/git'
import { useHostsStore } from '@renderer/stores/hosts'
import { mountGuard, seedStores, settle } from './fixtures'

const APP = '/Users/me/code/app'
const HEAD = 'a'.repeat(40)
const REMOTES = {
  github: {
    name: 'origin',
    url: 'https://github.com/me/app.git',
    github: { owner: 'me', repo: 'app' },
  },
  gitlab: {
    name: 'origin',
    url: 'https://gitlab.com/me/app.git',
    github: null,
    gitlab: {
      host: 'gitlab.com',
      webOrigin: 'https://gitlab.com',
      glabHost: 'gitlab.com',
      fullPath: 'me/app',
      namespace: 'me',
      repo: 'app',
    },
  },
} satisfies Record<string, GitStatus['remote']>
type Provider = keyof typeof REMOTES

const status = (provider: Provider, unstaged = 0): GitStatus => ({
  projectPath: APP,
  repo: { root: APP, gitDir: `${APP}/.git` },
  head: { branch: 'work', oid: HEAD, detached: false },
  upstream: { name: 'origin/work', ahead: 0, behind: 0 },
  base: null,
  changes: { staged: 0, unstaged, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 },
  operation: null,
  commits: [],
  remote: REMOTES[provider],
  defaultBranch: 'main',
  push: {
    kind: 'remote',
    remote: 'origin',
    github: REMOTES[provider].github,
    branch: 'work',
    setUpstream: false,
  },
  lastFetchedAt: null,
  updatedAt: 1,
  stale: false,
})

const pullRequest = (provider: Provider, change: Partial<PullRequest> = {}): PullRequest => ({
  provider,
  url:
    provider === 'gitlab'
      ? 'https://gitlab.com/me/app/-/merge_requests/39'
      : 'https://github.com/me/app/pull/39',
  owner: 'me',
  repo: 'app',
  number: 39,
  title: 'Work',
  state: 'open',
  head: 'work',
  base: 'main',
  headOid: HEAD,
  checks: { state: 'passing', passed: 2, failed: 0, pending: 0, runs: [] },
  review: null,
  mergeable: 'clean',
  updatedAt: 1,
  author: null,
  createdAt: 1,
  mergedAt: null,
  closedAt: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  ...change,
})

let blocker: MergeBlocker | null = null
let answers = true
Object.assign(window.kettu, {
  agents: {
    request: (method: string, params?: { url: string }) =>
      method === 'git.mergeOptions' && answers
        ? Promise.resolve<MergeOptions>({
            url: params!.url,
            headOid: HEAD,
            base: 'main',
            methods: ['squash'],
            defaultMethod: 'squash',
            blocker,
          })
        : new Promise(() => {}),
    onEvent: () => () => {},
    onConnection: () => () => {},
  },
})

afterEach(() => {
  cleanup()
  answers = true
})

/** Whether the branch popover's PR row and the Git pane's card each call it ready. */
async function readyIn(shown: GitStatus, pr: PullRequest) {
  seedStores()
  useGitStore.setState({ status: { [APP]: shown }, currentPr: { [APP]: pr }, merges: {} })
  setGitPaneTab('panel', 'pr')
  const guard = mountGuard()
  const none = (): void => {}
  try {
    const popover = render(
      <TooltipProvider delay={0}>
        <BranchPopover
          status={shown}
          pr={pr}
          onClose={none}
          onSwitch={none}
          onHandOff={none}
          onOpenPane={none}
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    const pane = render(
      <TooltipProvider delay={0}>
        <GitPane projectPath={APP} panel="panel" />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('merge state')
    const number = `${pr.provider === 'gitlab' ? '!' : '#'}${pr.number}`
    const readyText = i18n.t('git:popover.pr.ready', { number })
    const mergeLabel = i18n.t('git:merge.method.squash')
    return {
      popover: popover.container.textContent.includes(readyText),
      pane: pane.container.textContent.includes(mergeLabel),
    }
  } finally {
    guard.restore()
  }
}

const NOWHERE = { popover: false, pane: false }

describe.each(['github', 'gitlab'] as const)('a merge on %s', (provider) => {
  it('is ready everywhere when nothing blocks it', async () => {
    blocker = null
    expect(await readyIn(status(provider), pullRequest(provider))).toEqual({
      popover: true,
      pane: true,
    })
  })

  // Only the platform's answer tells these; the pull request itself looks ready.
  it.each<MergeBlocker>([
    'queue',
    'queued',
    'permission',
    'methods',
    'behind',
    'discussions',
    'blocked',
    'unknown',
  ])('is ready nowhere when the platform answers %s', async (answer) => {
    blocker = answer
    expect(await readyIn(status(provider), pullRequest(provider))).toEqual(NOWHERE)
  })

  it('is ready nowhere with changes to commit first', async () => {
    blocker = 'queue'
    expect(await readyIn(status(provider, 1), pullRequest(provider))).toEqual(NOWHERE)
  })

  it('asks again once the pull request changed, and keeps the last answer meanwhile', async () => {
    seedStores()
    blocker = 'queue'
    const pane = (
      <TooltipProvider delay={0}>
        <GitPane projectPath={APP} panel="panel" />
      </TooltipProvider>
    )
    const show = (updatedAt: number): void =>
      useGitStore.setState({
        status: { [APP]: status(provider) },
        currentPr: { [APP]: pullRequest(provider, { updatedAt }) },
        merges: {},
      })
    show(1)
    setGitPaneTab('panel', 'pr')
    const { container } = render(pane)
    await settle()
    const says = (answer: 'queue' | 'queued'): boolean =>
      container.textContent.includes(i18n.t(`git:pane.pr.blocker.${answer}`))
    expect(says('queue')).toBe(true)

    answers = false
    act(() => show(2))
    await settle()
    expect(says('queue')).toBe(true)

    answers = true
    blocker = 'queued'
    act(() => show(3))
    await settle()
    expect(says('queued')).toBe(true)
  })

  const checks = { passed: 0, failed: 0, pending: 0, runs: [] }
  it.each<[MergeBlocker, Partial<PullRequest>]>([
    ['checksFailed', { checks: { ...checks, state: 'failing', failed: 1 } }],
    ['checksPending', { checks: { ...checks, state: 'pending', pending: 1 } }],
    ['checksUnknown', { checks: { ...checks, state: 'none', unknown: true } }],
    ['conflicts', { mergeable: 'conflicting' }],
    ['reviewRequired', { review: 'review_required', mergeable: 'blocked' }],
    ['changesRequested', { review: 'changes_requested', mergeable: 'blocked' }],
    ['draft', { state: 'draft', mergeable: 'blocked' }],
    ['behind', { mergeable: 'blocked' }],
  ])('is ready nowhere when the pull request shows %s', async (answer, change) => {
    blocker = answer
    expect(await readyIn(status(provider), pullRequest(provider, change))).toEqual(NOWHERE)
  })
})

describe('PR merge deleteBranch gating on older computers', () => {
  const REMOTE_HOST_ID = 'a'.repeat(32)
  const REMOTE_APP = onHost(REMOTE_HOST_ID, '/work/app')

  it('disables Delete branch after merge on 0.2.17 without sending deleteBranch, and keeps it working on local and 0.2.18', async () => {
    await applyLanguage('en')
    const originalAgents = window.kettu.agents
    const originalHosts = window.kettu.hosts
    const mergeRequests: Array<{ host: string; params: Record<string, unknown> }> = []

    const answerMergeRpc = (hostTag: string, method: string, params?: Record<string, unknown>) => {
      if (method === 'git.mergeOptions') {
        return Promise.resolve<MergeOptions>({
          url: String(params?.url ?? ''),
          headOid: HEAD,
          base: 'main',
          methods: ['squash'],
          defaultMethod: 'squash',
          blocker: null,
        })
      }
      if (method === 'git.mergePullRequest') {
        mergeRequests.push({ host: hostTag, params: { ...(params ?? {}) } })
        return Promise.resolve(pullRequest('github', { state: 'merged', crossRepository: false }))
      }
      if (method === 'git.status') return Promise.resolve(status('github'))
      return new Promise(() => {})
    }

    Object.defineProperty(window.kettu, 'agents', {
      value: new Proxy(originalAgents, {
        get(target, key) {
          if (key === 'request') {
            return (method: string, params?: Record<string, unknown>) =>
              answerMergeRpc('local', method, params)
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })
    Object.defineProperty(window.kettu, 'hosts', {
      value: new Proxy(originalHosts, {
        get(target, key) {
          if (key === 'request') {
            return (hostId: string, method: string, params?: Record<string, unknown>) =>
              answerMergeRpc(hostId, method, params)
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })

    const runScenario = async (
      projectPath: string,
      remote?: { version?: string; expectBlocked: boolean },
    ) => {
      seedStores()
      if (remote) {
        const hostStatus = useHostsStore.getState().status!
        useHostsStore.setState({
          status: {
            ...hostStatus,
            hosts: [
              ...(hostStatus.hosts ?? []),
              {
                id: REMOTE_HOST_ID,
                publicKey: 'key-remote',
                name: 'Studio',
                platform: 'linux',
                version: remote.version ?? '',
                addresses: [],
                deviceName: 'Studio',
                addedAt: 1,
                lastOnlineAt: 1,
                removed: false,
                connection: { state: 'online', peer: true },
              },
            ],
          },
        })
      }
      const repoStatus: GitStatus = {
        ...status('github'),
        projectPath,
        repo: { root: projectPath, gitDir: `${projectPath}/.git` },
      }
      const pr = pullRequest('github', { crossRepository: false })
      useGitStore.setState({
        status: { [projectPath]: repoStatus },
        currentPr: { [projectPath]: pr },
        merges: {},
        dialogs: {},
      })
      setGitPaneTab('panel-pr-older', 'pr')
      const guard = mountGuard()
      try {
        const view = render(
          <TooltipProvider delay={0}>
            <GitPane projectPath={projectPath} panel="panel-pr-older" />
            <GitDialogsHost />
          </TooltipProvider>,
          guard.rootOptions,
        )
        await settle()

        const menuTrigger = view.container.querySelector<HTMLButtonElement>('.kg-pr-split__menu')
        expect(menuTrigger).not.toBeNull()
        fireEvent.click(menuTrigger!)
        await settle()

        const deleteItem = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')
        expect(deleteItem).not.toBeNull()
        const isBlocked = remote?.expectBlocked === true
        if (isBlocked) {
          const reason = i18n.t('common:errors.hostTooOld', { host: 'Studio' })
          expect(deleteItem!.getAttribute('aria-disabled')).toBe('true')
          expect(deleteItem!.getAttribute('data-multiline')).toBe('')
          expect(deleteItem!.textContent).toContain(reason)
        } else {
          expect(deleteItem!.getAttribute('aria-disabled')).not.toBe('true')
          fireEvent.click(deleteItem!)
          await settle()
        }

        fireEvent.keyDown(document, { key: 'Escape' })
        await settle()

        const mergeBtn = view.container.querySelector<HTMLButtonElement>('.kg-pr-split__main')
        expect(mergeBtn).not.toBeNull()
        fireEvent.click(mergeBtn!)
        await settle()

        const dialog =
          (queryProtectedOverlayLayers('[role="alertdialog"]')[0] as HTMLElement | undefined) ??
          document.querySelector<HTMLElement>('[role="alertdialog"]')
        expect(dialog).not.toBeNull()
        if (isBlocked) {
          expect(dialog!.textContent).not.toContain('delete the remote branch')
        } else {
          expect(dialog!.textContent).toContain('delete the remote branch')
        }

        const confirmBtn = [...dialog!.querySelectorAll('button')].find(
          (b) => b.textContent?.trim() === i18n.t('git:merge.action'),
        )
        expect(confirmBtn).not.toBeUndefined()
        fireEvent.click(confirmBtn!)
        await settle()
        guard.expectNoCrash(`PR merge ${remote ? (remote.version ?? 'unknown') : 'local'}`)
        view.unmount()
      } finally {
        guard.restore()
      }
    }

    try {
      await runScenario(REMOTE_APP, { version: '0.2.17', expectBlocked: true })
      expect(mergeRequests).toHaveLength(1)
      expect(mergeRequests[0]!.host).toBe(REMOTE_HOST_ID)
      expect(mergeRequests[0]!.params.deleteBranch).toBeUndefined()

      await runScenario(REMOTE_APP, { expectBlocked: true })
      expect(mergeRequests).toHaveLength(2)
      expect(mergeRequests[1]!.host).toBe(REMOTE_HOST_ID)
      expect(mergeRequests[1]!.params.deleteBranch).toBeUndefined()

      await runScenario(REMOTE_APP, { version: '0.0.0', expectBlocked: true })
      expect(mergeRequests).toHaveLength(3)
      expect(mergeRequests[2]!.host).toBe(REMOTE_HOST_ID)
      expect(mergeRequests[2]!.params.deleteBranch).toBeUndefined()

      await runScenario(APP)
      expect(mergeRequests).toHaveLength(4)
      expect(mergeRequests[3]!.host).toBe('local')
      expect(mergeRequests[3]!.params.deleteBranch).toBe(true)

      await runScenario(REMOTE_APP, { version: '0.2.18', expectBlocked: false })
      expect(mergeRequests).toHaveLength(5)
      expect(mergeRequests[4]!.host).toBe(REMOTE_HOST_ID)
      expect(mergeRequests[4]!.params.deleteBranch).toBe(true)
    } finally {
      Object.defineProperty(window.kettu, 'agents', { value: originalAgents, configurable: true })
      Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
    }
  })
})


describe('PR changed files older-host hint', () => {
  const REMOTE_HOST_ID = 'c'.repeat(32)
  const REMOTE_APP = onHost(REMOTE_HOST_ID, '/work/pr-files')

  it('shows the older-host hint in all three changed-files views on unknown_method and keeps ordinary errors', async () => {
    await applyLanguage('en')
    const originalHosts = window.kettu.hosts
    let mode: 'unknown_method' | 'internal' = 'unknown_method'

    Object.defineProperty(window.kettu, 'hosts', {
      value: new Proxy(originalHosts, {
        get(target, key) {
          if (key === 'request') {
            return (_hostId: string, method: string, params?: Record<string, unknown>) => {
              if (method === 'git.pullRequestFiles') {
                return Promise.reject(
                  mode === 'unknown_method'
                    ? new PortRequestError({
                        code: 'unknown_method',
                        message: 'Unknown method: git.pullRequestFiles',
                      })
                    : new PortRequestError({
                        code: 'internal',
                        message: 'gh api failed',
                      }),
                )
              }
              if (method === 'git.mergeOptions') {
                return Promise.resolve<MergeOptions>({
                  url: String(params?.url ?? ''),
                  headOid: HEAD,
                  base: 'main',
                  methods: ['squash'],
                  defaultMethod: 'squash',
                  blocker: null,
                })
              }
              return new Promise(() => {})
            }
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })

    const seedRemote = () => {
      seedStores()
      const hostStatus = useHostsStore.getState().status!
      useHostsStore.setState({
        status: {
          ...hostStatus,
          hosts: [
            ...(hostStatus.hosts ?? []),
            {
              id: REMOTE_HOST_ID,
              publicKey: 'key-remote',
              name: 'Studio',
              platform: 'linux',
              version: '0.2.17',
              addresses: [],
              deviceName: 'Studio',
              addedAt: 1,
              lastOnlineAt: 1,
              removed: false,
              connection: { state: 'online', peer: true },
            },
          ],
        },
      })
    }

    const remoteStatus: GitStatus = {
      ...status('github'),
      projectPath: REMOTE_APP,
      repo: { root: REMOTE_APP, gitDir: `${REMOTE_APP}/.git` },
    }
    const olderMsg = i18n.t('common:errors.hostTooOld', { host: 'Studio' })
    const failedMsg = i18n.t('git:pane.pr.filesLoadFailed')
    const openOnGitHub = i18n.t('git:pr.openOnGitHub')

    try {
      // 1. unknown_method -> older-host message in PrFilesView + MaximizedPullRequest left & right
      mode = 'unknown_method'
      seedRemote()
      const prOld = pullRequest('github', {
        number: 101,
        url: 'https://github.com/me/app/pull/101',
      })
      const filesViewOld = render(
        <TooltipProvider delay={0}>
          <PrFilesView
            status={remoteStatus}
            panelProjectPath={REMOTE_APP}
            pr={prOld}
            onBack={() => {}}
          />
        </TooltipProvider>,
      )
      await settle()
      expect(filesViewOld.container.textContent).toContain(olderMsg)
      expect(filesViewOld.container.textContent).not.toContain(failedMsg)
      expect(filesViewOld.container.textContent).toContain(openOnGitHub)
      filesViewOld.unmount()

      const maxViewOld = render(
        <TooltipProvider delay={0}>
          <MaximizedPullRequest
            status={remoteStatus}
            pr={prOld}
            gh="ready"
            files={[]}
            changesError={null}
            panel="panel-pr-max"
            panelProjectPath={REMOTE_APP}
            maximizedPrefs={DEFAULT_MAXIMIZED_PREFS}
            onHandOff={() => {}}
          />
        </TooltipProvider>,
      )
      await settle()
      const oldListCol = maxViewOld.container.querySelector('[data-git-col="pr-list"]')!
      const oldDetailCol = maxViewOld.container.querySelector('[data-git-col="pr-detail"]')!
      expect(oldListCol.textContent).toContain(olderMsg)
      expect(oldListCol.textContent).not.toContain(failedMsg)
      expect(oldDetailCol.textContent).toContain(olderMsg)
      expect(oldDetailCol.textContent).not.toContain(failedMsg)
      expect(oldDetailCol.textContent).toContain(openOnGitHub)
      maxViewOld.unmount()

      // 2. Ordinary error -> keeps filesLoadFailed in all three places
      mode = 'internal'
      seedRemote()
      const prErr = pullRequest('github', {
        number: 102,
        url: 'https://github.com/me/app/pull/102',
      })
      const filesViewErr = render(
        <TooltipProvider delay={0}>
          <PrFilesView
            status={remoteStatus}
            panelProjectPath={REMOTE_APP}
            pr={prErr}
            onBack={() => {}}
          />
        </TooltipProvider>,
      )
      await settle()
      expect(filesViewErr.container.textContent).toContain(failedMsg)
      expect(filesViewErr.container.textContent).not.toContain(olderMsg)
      expect(filesViewErr.container.textContent).toContain(openOnGitHub)
      filesViewErr.unmount()

      const maxViewErr = render(
        <TooltipProvider delay={0}>
          <MaximizedPullRequest
            status={remoteStatus}
            pr={prErr}
            gh="ready"
            files={[]}
            changesError={null}
            panel="panel-pr-max"
            panelProjectPath={REMOTE_APP}
            maximizedPrefs={DEFAULT_MAXIMIZED_PREFS}
            onHandOff={() => {}}
          />
        </TooltipProvider>,
      )
      await settle()
      const errListCol = maxViewErr.container.querySelector('[data-git-col="pr-list"]')!
      const errDetailCol = maxViewErr.container.querySelector('[data-git-col="pr-detail"]')!
      expect(errListCol.textContent).toContain(failedMsg)
      expect(errListCol.textContent).not.toContain(olderMsg)
      expect(errDetailCol.textContent).toContain(failedMsg)
      expect(errDetailCol.textContent).not.toContain(olderMsg)
      expect(errDetailCol.textContent).toContain(openOnGitHub)
      maxViewErr.unmount()
    } finally {
      Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
    }
  })
})
