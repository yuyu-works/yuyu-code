import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { BranchGraphCommit, ChangedFile, CommitDetails, GitStatus } from '@shared/git'
import { SESSION_EXISTING_WORKTREE_FEATURE } from '@shared/remote/protocol'
import { DropdownMenu, DropdownMenuContent } from '@renderer/components/ui/dropdown-menu'
import { parseDiffFromFile } from '@pierre/diffs'
import { extractDiffChangeRefs } from '@shared/diff-change'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { DiffPreview } from '@renderer/features/files/diff-preview'
import { BranchPopover } from '@renderer/features/git/branch-popover'
import { useFrontGitMenuSnapshot } from '@renderer/features/git/git-menu'
import { BranchTrayLink } from '@renderer/features/git/git-status'
import { CommitContextMenuItems } from '@renderer/features/git/history/commit-menu'
import { HistoryCommitDetails } from '@renderer/features/git/history/history-commit-details'
import { HistoryDetailsPanel } from '@renderer/features/git/history/history-details-panel'
import { HistoryMultiCommitDetails } from '@renderer/features/git/history/history-multi-commit-details'
import GitPane from '@renderer/features/git/pane/git-pane'
import { CommitSplitButton } from '@renderer/features/git/parts/commit-split-button'
import { BranchSwitcherPanel } from '@renderer/features/git/switcher/branch-switcher-view'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { useFilesStore } from '@renderer/stores/files'
import { setGitPaneTab, useGitStore } from '@renderer/stores/git'
import {
  toggleDiffChange,
  useGitPartialSelectionStore,
} from '@renderer/stores/git-partial-selection'
import { setCommitAction } from '@renderer/stores/git-commit-action'
import { useHostsStore } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openSession, useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

const FILES: ChangedFile[] = [
  { path: 'a.ts', oldPath: null, status: 'modified', insertions: 1, deletions: 0 },
]

const APP = '/Users/me/code/app'
const SITE = '/Users/me/code/site'

function status(projectPath: string, updatedAt = 1): GitStatus {
  return {
    projectPath,
    repo: { root: projectPath, gitDir: `${projectPath}/.git` },
    head: { branch: 'main', oid: 'a'.repeat(40), detached: false },
    upstream: null,
    base: null,
    changes: {
      staged: 0,
      unstaged: 1,
      untracked: 0,
      conflicted: 0,
      insertions: 1,
      deletions: 0,
    },
    operation: null,
    commits: [],
    remote: null,
    defaultBranch: 'main',
    push: { kind: 'noRemote' },
    lastFetchedAt: null,
    updatedAt,
    stale: false,
  }
}

const SAMPLE_COMMITS: BranchGraphCommit[] = [
  {
    oid: 'a'.repeat(40),
    shortOid: 'aaaaaaa',
    parents: ['b'.repeat(40)],
    subject: 'feat(refund): keep order locked',
    authorName: 'Mia Zhou',
    authorEmail: 'mia@example.com',
    authoredAt: 1_735_000_000_000,
    refs: [{ name: 'main', kind: 'head', current: true }],
    onRemote: true,
  },
  {
    oid: 'b'.repeat(40),
    shortOid: 'bbbbbbb',
    parents: [],
    subject: 'chore: initial setup',
    authorName: 'Lin Chen',
    authorEmail: 'lin@example.com',
    authoredAt: 1_734_900_000_000,
    refs: [],
    onRemote: true,
  },
]

// The page's requests never answer, but the commit box only shows once the changes are known.
let graphHandler: (params: Record<string, unknown>) => Promise<unknown> = () =>
  Promise.resolve({
    commits: [],
    headOid: 'a'.repeat(40),
    currentBranch: 'main',
    detached: false,
    hasMore: false,
    nextSkip: 0,
    remotes: [],
  })
const cancelledRequests: string[] = []
let extraRequestHandler:
  ((method: string, params?: Record<string, unknown>) => Promise<unknown> | undefined) | null = null

Object.assign(window.kettu, {
  agents: {
    request: (method: string, params?: Record<string, unknown>) => {
      const handled = extraRequestHandler?.(method, params)
      if (handled !== undefined) return handled
      return method === 'git.changes'
        ? Promise.resolve(FILES)
        : method === 'git.graph'
          ? graphHandler(params ?? {})
          : method === 'git.cancelGraph'
            ? (cancelledRequests.push(String(params?.requestId ?? '')),
              Promise.resolve({ cancelled: true }))
            : new Promise(() => {})
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
  },
})

afterEach(() => {
  cleanup()
  cancelledRequests.length = 0
  extraRequestHandler = null
  useGitPartialSelectionStore.setState({ byProject: {} })
  graphHandler = () =>
    Promise.resolve({
      commits: [],
      headOid: 'a'.repeat(40),
      currentBranch: 'main',
      detached: false,
      hasMore: false,
      nextSkip: 0,
      remotes: [],
    })
})

it('keeps one commit box across tab, repository and status changes', async () => {
  seedStores()
  useGitStore.setState({ status: { [APP]: status(APP), [SITE]: status(SITE) } })
  const guard = mountGuard()
  const pane = (projectPath: string) => (
    <TooltipProvider delay={0}>
      <GitPane projectPath={projectPath} panel="panel" />
    </TooltipProvider>
  )
  try {
    const { container, rerender } = render(pane(APP), guard.rootOptions)
    await settle()
    const boxes = () => container.querySelectorAll('[data-git-commit-box]').length
    expect(boxes()).toBe(1)
    expect(container.querySelector('[data-git-stash]')).toBeNull()

    for (const tab of ['history', 'pr'] as const) {
      act(() => setGitPaneTab('panel', tab))
      await settle()
      expect(boxes()).toBe(0)
      act(() => setGitPaneTab('panel', 'changes'))
      await settle()
      expect(boxes()).toBe(1)
    }

    for (const path of [SITE, APP]) {
      rerender(pane(path))
      await settle()
      expect(boxes()).toBe(1)
    }

    act(() => useGitStore.setState((s) => ({ status: { ...s.status, [APP]: status(APP, 2) } })))
    await settle()
    expect(boxes()).toBe(1)
    guard.expectNoCrash('Git pane')
  } finally {
    guard.restore()
  }
})

it('renders the maximized Git pane with one toolbar, sync group, and one commit box', async () => {
  seedStores()
  useGitStore.setState({ status: { [APP]: status(APP) } })
  const guard = mountGuard()
  try {
    const { container, rerender } = render(
      <TooltipProvider delay={0}>
        <GitPane projectPath={APP} panel="panel-max" maximized />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    expect(container.querySelector('[data-git-maximized-toolbar]')).not.toBeNull()
    expect(container.querySelectorAll('[data-git-sync]').length).toBe(3)
    expect(container.querySelectorAll('[data-git-commit-box]').length).toBe(1)
    expect(container.querySelector('[data-git-maximized-changes]')).not.toBeNull()

    act(() => setGitPaneTab('panel-max', 'history'))
    await settle()
    expect(container.querySelector('[data-git-maximized-history]')).not.toBeNull()
    expect(container.querySelectorAll('[data-git-commit-box]').length).toBe(0)

    // Restoring keeps rendering cleanly without dropping into a crash.
    rerender(
      <TooltipProvider delay={0}>
        <GitPane projectPath={APP} panel="panel-max" maximized={false} />
      </TooltipProvider>,
    )
    await settle()
    expect(container.querySelector('[data-git-maximized-toolbar]')).toBeNull()
    guard.expectNoCrash('Maximized Git pane')
  } finally {
    guard.restore()
  }
})

it('filters commits through one token search field and clears empty results', async () => {
  seedStores()
  useGitStore.setState({ status: { [APP]: status(APP) } })
  const seenFilters: unknown[] = []
  graphHandler = (params) => {
    const filter = params.filter as { messages?: string[]; paths?: string[] } | undefined
    if (filter) seenFilters.push(filter)
    const commits = !filter
      ? SAMPLE_COMMITS
      : filter.paths?.includes('missing')
        ? []
        : [SAMPLE_COMMITS[0]!]
    return Promise.resolve({
      commits,
      headOid: 'a'.repeat(40),
      currentBranch: 'main',
      detached: false,
      hasMore: false,
      nextSkip: commits.length,
      remotes: [],
    })
  }
  const guard = mountGuard()
  try {
    act(() => setGitPaneTab('panel-filter', 'history'))
    const { container } = render(
      <TooltipProvider delay={0}>
        <GitPane projectPath={APP} panel="panel-filter" maximized />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    const input = container.querySelector<HTMLInputElement>(
      '[data-git-history-filter] input[role="combobox"]',
    )
    expect(input).not.toBeNull()

    // Typing opens message / path / text / matching-author suggestions; ArrowDown + Enter picks path.
    fireEvent.focus(input!)
    fireEvent.change(input!, { target: { value: 'missing' } })
    await settle()
    expect(document.querySelector('[data-history-filter-menu]')).not.toBeNull()
    expect(document.querySelector('[data-filter-option="message"]')).not.toBeNull()
    expect(document.querySelector('[data-filter-option="path"]')).not.toBeNull()
    expect(document.querySelector('[data-filter-option="text"]')).not.toBeNull()

    fireEvent.keyDown(input!, { key: 'ArrowDown' })
    fireEvent.keyDown(input!, { key: 'Enter' })
    await settle()
    expect(container.querySelectorAll('[data-filter-token="path"]').length).toBe(1)
    expect(seenFilters).toContainEqual({ paths: ['missing'] })
    expect(container.querySelector('[data-history-no-matches]')).not.toBeNull()

    // Clicking Clear filters restores unfiltered commits without hiding the search field.
    const clearBtn = container.querySelector<HTMLButtonElement>('[data-history-filter-clear]')
    expect(clearBtn).not.toBeNull()
    fireEvent.click(clearBtn!)
    await settle()
    expect(container.querySelectorAll('[data-filter-token]').length).toBe(0)
    expect(container.querySelector('[data-history-no-matches]')).toBeNull()

    // Backspace on an empty input removes the last token; Escape clears remaining tokens.
    fireEvent.change(input!, { target: { value: 'Mia' } })
    await settle()
    expect(document.querySelector('[data-filter-option="author"]')).not.toBeNull()
    fireEvent.keyDown(input!, { key: 'Enter' })
    await settle()
    expect(container.querySelectorAll('[data-filter-token="message"]').length).toBe(1)

    fireEvent.keyDown(input!, { key: 'Backspace' })
    await settle()
    expect(container.querySelectorAll('[data-filter-token]').length).toBe(0)

    guard.expectNoCrash('History commit filter')
  } finally {
    guard.restore()
  }
})

it('writes commit messages after typing text and commits reconciled unmounted partial selections', async () => {
  seedStores()
  useGitStore.setState({ status: { [APP]: status(APP) }, box: {}, leftOut: {} })

  const oldVer = 'a'.repeat(64)
  const v1 = '1'.repeat(64)
  const v2 = '2'.repeat(64)
  const baseText = 'a1\np1\np2\np3\np4\nb1\np5\np6\np7\np8\nc1\n'
  const v1Text = 'a2\np1\np2\np3\np4\nb2\np5\np6\np7\np8\nc1\n'
  const v2Text = 'a2\np1\np2\np3\np4\nb2\np5\np6\np7\np8\nc2\n'
  const parsedV1 = parseDiffFromFile(
    { name: 'a.ts', contents: baseText },
    { name: 'a.ts', contents: v1Text },
  )
  const v1Changes = extractDiffChangeRefs({
    oldLines: parsedV1.deletionLines,
    newLines: parsedV1.additionLines,
    hunks: parsedV1.hunks,
    isPartial: parsedV1.isPartial,
  })
  // Untick the second hunk while DiffPreview is unmounted, then simulate disk edit to v2.
  toggleDiffChange(
    APP,
    { path: 'a.ts', oldPath: null, oldVersion: oldVer, newVersion: v1, changes: v1Changes },
    1,
  )

  const committedPartials: unknown[] = []
  let generatedIndex = 0
  extraRequestHandler = (method, params) => {
    if (method === 'git.fileDiff') {
      return Promise.resolve({
        path: 'a.ts',
        oldText: baseText,
        newText: v2Text,
        binary: false,
        tooLarge: false,
        oldVersion: oldVer,
        newVersion: v2,
      })
    }
    if (method === 'git.commitMessage') {
      generatedIndex++
      return Promise.resolve(generatedIndex === 1 ? 'feat: first ai msg' : 'feat: second ai msg')
    }
    if (method === 'git.commitChanges') {
      committedPartials.push(params?.partialFiles)
      return Promise.resolve({ status: status(APP, 3), log: '' })
    }
    return undefined
  }

  const guard = mountGuard()
  try {
    act(() => setGitPaneTab('panel-commit', 'changes'))
    const { container } = render(
      <TooltipProvider delay={0}>
        <GitPane projectPath={APP} panel="panel-commit" />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const subjectInput = container.querySelector<HTMLInputElement>('.kg-commit__subject')
    const draftButton = container.querySelector<HTMLButtonElement>('.kg-commit__draft button')
    const commitButton = container.querySelector<HTMLButtonElement>(
      '.kg-commit__foot button[type="button"]',
    )
    expect(subjectInput).not.toBeNull()
    expect(draftButton).not.toBeNull()
    expect(commitButton).not.toBeNull()

    // Click AI write when empty -> fills commit message.
    fireEvent.click(draftButton!)
    await settle()
    expect(subjectInput!.value).toBe('feat: first ai msg')

    // Type manual text into the box, then click AI write again -> replaces with fresh AI message.
    fireEvent.change(subjectInput!, { target: { value: 'manual wip' } })
    expect(subjectInput!.value).toBe('manual wip')
    fireEvent.click(draftButton!)
    await settle()
    expect(subjectInput!.value).toBe('feat: second ai msg')

    // Click Commit -> sends reconciled v2 partial selection rather than stale v1.
    fireEvent.click(commitButton!)
    await settle()
    expect(committedPartials).toHaveLength(1)
    expect((committedPartials[0] as { newVersion: string }[])[0]?.newVersion).toBe(v2)

    guard.expectNoCrash('CommitBox AI draft and partial commit')
  } finally {
    guard.restore()
  }
})

it('does not trap vertical wheel scrolling on an expanded inline diff (#11312)', async () => {
  seedStores()
  useGitStore.setState({ status: { [APP]: status(APP) }, box: {}, leftOut: {} })

  const multiFiles: ChangedFile[] = [
    { path: 'a.ts', oldPath: null, status: 'modified', insertions: 3, deletions: 1 },
    { path: 'b.ts', oldPath: null, status: 'modified', insertions: 2, deletions: 0 },
    { path: 'c.ts', oldPath: null, status: 'modified', insertions: 1, deletions: 0 },
  ]
  extraRequestHandler = (method, params) => {
    if (method === 'git.changes') return Promise.resolve(multiFiles)
    if (method === 'git.fileDiff' && params?.path === 'a.ts') {
      return Promise.resolve({
        path: 'a.ts',
        oldText: 'line1\nline2\nline3\n',
        newText: 'line1\nline2-edited\nline3\nline4\nline5\n',
        binary: false,
        tooLarge: false,
        oldVersion: 'a'.repeat(64),
        newVersion: 'b'.repeat(64),
      })
    }
    return undefined
  }

  const guard = mountGuard()
  try {
    act(() => setGitPaneTab('panel-inline-scroll', 'changes'))
    const { container } = render(
      <TooltipProvider delay={0}>
        <GitPane projectPath={APP} panel="panel-inline-scroll" />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    // Alt+click expands the inline diff for `a.ts`.
    const rowMain = container.querySelector<HTMLButtonElement>(
      '[data-file-entry="a.ts"] .kg-row__main',
    )
    expect(rowMain).not.toBeNull()
    fireEvent.click(rowMain!, { altKey: true })
    await settle()

    const inlineScroll = container.querySelector<HTMLDivElement>('[data-inline-diff-scroll]')
    const treeScroll = container.querySelector<HTMLDivElement>('[data-tree-scroll]')
    expect(inlineScroll).not.toBeNull()
    expect(treeScroll).not.toBeNull()
    expect(inlineScroll!.className).not.toContain('overscroll-contain')

    // Simulate a scrollable outer file tree and scrollable inner inline diff.
    Object.defineProperty(treeScroll!, 'clientHeight', { value: 300, configurable: true })
    Object.defineProperty(treeScroll!, 'scrollHeight', { value: 900, configurable: true })
    treeScroll!.scrollTop = 100

    Object.defineProperty(inlineScroll!, 'clientHeight', { value: 200, configurable: true })
    Object.defineProperty(inlineScroll!, 'scrollHeight', { value: 500, configurable: true })

    // 1. Mid-diff scroll stays on the inner container without hijacking the outer tree.
    inlineScroll!.scrollTop = 50
    const midWheel = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true })
    inlineScroll!.dispatchEvent(midWheel)
    expect(midWheel.defaultPrevented).toBe(false)
    expect(treeScroll!.scrollTop).toBe(100)

    // 2. At the bottom bound of the inline diff, downward wheel continues scrolling the tree.
    inlineScroll!.scrollTop = 300
    const bottomWheel = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true })
    inlineScroll!.dispatchEvent(bottomWheel)
    expect(bottomWheel.defaultPrevented).toBe(true)
    expect(treeScroll!.scrollTop).toBe(180)

    // 3. At the top bound of the inline diff, upward wheel continues scrolling the tree upward.
    inlineScroll!.scrollTop = 0
    const topWheel = new WheelEvent('wheel', { deltaY: -50, bubbles: true, cancelable: true })
    inlineScroll!.dispatchEvent(topWheel)
    expect(topWheel.defaultPrevented).toBe(true)
    expect(treeScroll!.scrollTop).toBe(130)

    // 4. Predominantly horizontal wheel gestures are never intercepted.
    const horizWheel = new WheelEvent('wheel', {
      deltaX: 90,
      deltaY: 5,
      bubbles: true,
      cancelable: true,
    })
    inlineScroll!.dispatchEvent(horizWheel)
    expect(horizWheel.defaultPrevented).toBe(false)
    expect(treeScroll!.scrollTop).toBe(130)

    guard.expectNoCrash('Inline diff wheel chaining')
  } finally {
    guard.restore()
  }
})

describe('older computer (0.2.17) Git history and Git operations gating', () => {
  const REMOTE_HOST_ID = 'b'.repeat(32)
  const REMOTE_APP = onHost(REMOTE_HOST_ID, '/work/app')
  const OID_1 = '1'.repeat(40)
  const OID_2 = '2'.repeat(40)
  const OID_0 = '0'.repeat(40)

  const MULTI_COMMITS: BranchGraphCommit[] = [
    {
      oid: OID_1,
      shortOid: '1111111',
      parents: [OID_2],
      subject: 'second touch',
      authorName: 'Mia Zhou',
      authorEmail: 'mia@example.com',
      authoredAt: 1_735_000_200_000,
      refs: [{ name: 'main', kind: 'head', current: true }],
      onRemote: true,
    },
    {
      oid: OID_2,
      shortOid: '2222222',
      parents: [OID_0],
      subject: 'first touch',
      authorName: 'Mia Zhou',
      authorEmail: 'mia@example.com',
      authoredAt: 1_735_000_100_000,
      refs: [],
      onRemote: true,
    },
  ]

  function seedRemoteVersion(version: string) {
    const hostStatus = useHostsStore.getState().status ?? {
      self: { name: 'This Mac', platform: 'darwin' as const, version: '0.2.18', model: 'Mac' },
      hosts: [],
      plainTextKey: false,
      keyFailed: false,
    }
    useHostsStore.setState({
      status: {
        ...hostStatus,
        hosts: [
          ...(hostStatus.hosts ?? []).filter((h) => h.id !== REMOTE_HOST_ID),
          {
            id: REMOTE_HOST_ID,
            publicKey: 'key-old',
            name: 'OldBox',
            platform: 'linux',
            version,
            addresses: [],
            deviceName: 'OldBox',
            addedAt: 1,
            lastOnlineAt: 1,
            removed: false,
            connection: {
              state: 'online',
              peer: true,
              features: [SESSION_EXISTING_WORKTREE_FEATURE],
            },
          },
        ],
      },
    })
  }

  function patchGitRpc() {
    const originalAgents = window.kettu.agents
    const originalHosts = window.kettu.hosts
    const calls: Array<{ host: string; method: string; params: Record<string, unknown> }> = []

    const answer = (hostTag: string, method: string, params?: Record<string, unknown>) => {
      calls.push({ host: hostTag, method, params: { ...(params ?? {}) } })
      if (method === 'git.changes') return Promise.resolve(FILES)
      if (method === 'git.branches') {
        return Promise.resolve({
          branches: [
            { name: 'main', current: true, oid: OID_1, upstream: null, ahead: 0, behind: 0 },
            { name: 'feat', current: false, oid: OID_2, upstream: null, ahead: 0, behind: 0 },
          ],
          remoteBranches: [],
          remotes: ['origin'],
          worktrees: [],
        })
      }
      if (method === 'git.tags') return Promise.resolve([])
      if (method === 'git.stashes') return Promise.resolve([])
      if (method === 'git.graph') {
        return Promise.resolve({
          commits: MULTI_COMMITS,
          headOid: OID_1,
          currentBranch: 'main',
          detached: false,
          hasMore: false,
          nextSkip: MULTI_COMMITS.length,
          remotes: ['origin'],
        })
      }
      if (method === 'git.commit') {
        const oid = String(params?.oid ?? OID_1)
        const details: CommitDetails = {
          oid,
          parents: oid === OID_1 ? [OID_2] : [OID_0],
          subject: oid === OID_1 ? 'second touch' : 'first touch',
          body: '',
          authorName: 'Mia Zhou',
          authorEmail: 'mia@example.com',
          authoredAt: 1_735_000_200_000,
          files: [
            { path: 'shared.ts', oldPath: null, status: 'modified', insertions: 2, deletions: 1 },
          ],
        }
        return Promise.resolve(details)
      }
      if (method === 'git.fileDiff') {
        return Promise.resolve({
          path: 'shared.ts',
          oldPath: null,
          status: 'modified',
          binary: false,
          tooLarge: false,
          oldText: 'before\n',
          newText: 'after\n',
          hunks: [],
        })
      }
      if (method === 'git.compareCommits' || method === 'git.compareWorkingTree') {
        return Promise.resolve([
          { path: 'shared.ts', oldPath: null, status: 'modified', insertions: 2, deletions: 1 },
        ])
      }
      if (method === 'paths.places') return Promise.resolve({ home: '/home/me' })
      return new Promise(() => {})
    }

    Object.defineProperty(window.kettu, 'agents', {
      value: new Proxy(originalAgents, {
        get(target, key) {
          if (key === 'request') {
            return (method: string, params?: Record<string, unknown>) =>
              answer('local', method, params)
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
              answer(hostId, method, params)
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })

    return {
      calls,
      restore: () => {
        Object.defineProperty(window.kettu, 'agents', { value: originalAgents, configurable: true })
        Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
      },
    }
  }

  it('disables history filter, scope, branch sources, and multi-commit baseRef diff on 0.2.17 while keeping local and 0.2.18 enabled', async () => {
    await applyLanguage('en')
    const rpc = patchGitRpc()
    const expectedOldReason = i18n.t('common:errors.hostTooOld', { host: 'OldBox' })

    try {
      for (const scenario of [
        { label: '0.2.17', projectPath: REMOTE_APP, version: '0.2.17', older: true },
        { label: 'local', projectPath: APP, version: null, older: false },
        { label: '0.2.18', projectPath: REMOTE_APP, version: '0.2.18', older: false },
      ] as const) {
        rpc.calls.length = 0
        seedStores()
        if (scenario.version) seedRemoteVersion(scenario.version)
        const repoStatus: GitStatus = {
          ...status(scenario.projectPath),
          head: { branch: 'main', oid: OID_1, detached: false },
        }
        useGitStore.setState({ status: { [scenario.projectPath]: repoStatus } })
        setGitPaneTab(`hist-${scenario.label}`, 'history')
        const guard = mountGuard()

        try {
          // 1. Narrow Git pane history controls (search button + scope picker).
          const narrow = render(
            <TooltipProvider delay={0}>
              <GitPane projectPath={scenario.projectPath} panel={`hist-${scenario.label}`} />
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()

          const searchBtn = narrow.container.querySelector<HTMLButtonElement>(
            '[data-history-search-open]',
          )
          const scopeBtn = narrow.container.querySelector<HTMLButtonElement>('[data-history-scope]')
          expect(searchBtn, scenario.label).not.toBeNull()
          expect(scopeBtn, scenario.label).not.toBeNull()
          expect(searchBtn!.disabled, `${scenario.label} search`).toBe(scenario.older)
          expect(scopeBtn!.disabled, `${scenario.label} scope`).toBe(scenario.older)
          if (scenario.older) {
            expect(scopeBtn!.getAttribute('data-history-scope')).toBe('all')
            expect(scopeBtn!.getAttribute('title')).toContain(expectedOldReason)
            const graphCalls = rpc.calls.filter((c) => c.method === 'git.graph')
            expect(graphCalls.length).toBeGreaterThan(0)
            for (const c of graphCalls) {
              expect(c.params.filter).toBeUndefined()
              expect(c.params.head).toBeUndefined()
              expect(c.params.ref).toBeUndefined()
            }
          }
          narrow.unmount()

          // 2. Maximized Git pane: filter input hidden/disabled button + left branch sources disabled.
          const max = render(
            <TooltipProvider delay={0}>
              <GitPane
                projectPath={scenario.projectPath}
                panel={`hist-${scenario.label}`}
                maximized
              />
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()

          const filterInput = max.container.querySelector('[data-git-history-filter]')
          if (scenario.older) {
            expect(filterInput).toBeNull()
            const maxSearchBtn = max.container.querySelector<HTMLButtonElement>(
              '[data-history-search-open]',
            )
            expect(maxSearchBtn?.disabled).toBe(true)
          } else {
            expect(filterInput).not.toBeNull()
          }
          const localBranchRow = max.container.querySelector<HTMLButtonElement>(
            '[data-source-key="local:main"] button',
          )
          const allRow = max.container.querySelector<HTMLButtonElement>(
            '[data-source-key="all"] button',
          )
          expect(allRow, `${scenario.label} all source`).not.toBeNull()
          expect(allRow!.disabled).toBe(false)
          expect(localBranchRow, `${scenario.label} local:main source`).not.toBeNull()
          expect(localBranchRow!.disabled, `${scenario.label} branch source`).toBe(scenario.older)
          if (scenario.older) {
            expect(localBranchRow!.getAttribute('title')).toContain(expectedOldReason)
          }
          max.unmount()

          // 3. Multi-commit details preview with baseRef: never sends git.fileDiff with baseRef on 0.2.17.
          rpc.calls.length = 0
          const detailsView = render(
            <TooltipProvider delay={0}>
              <HistoryDetailsPanel
                projectPath={scenario.projectPath}
                status={repoStatus}
                commit={MULTI_COMMITS[0]!}
                selectedCommits={MULTI_COMMITS}
                layout="side"
              />
            </TooltipProvider>,
            guard.rootOptions,
          )
          if (scenario.older) {
            await waitFor(() => {
              const notice = detailsView.container.querySelector('[data-history-range-older-host]')
              expect(notice).not.toBeNull()
              expect(notice!.textContent).toContain(expectedOldReason)
            })
            expect(
              rpc.calls.filter((c) => c.method === 'git.fileDiff' && Boolean(c.params.baseRef)),
            ).toEqual([])
          } else {
            await waitFor(() => {
              expect(
                rpc.calls.filter((c) => c.method === 'git.fileDiff' && Boolean(c.params.baseRef))
                  .length,
              ).toBeGreaterThan(0)
            })
            expect(
              detailsView.container.querySelector('[data-history-range-older-host]'),
            ).toBeNull()
          }
          detailsView.unmount()
          guard.expectNoCrash(`Git history ${scenario.label}`)
        } finally {
          guard.restore()
        }
      }
    } finally {
      rpc.restore()
    }
  })

  it('disables all 10 older-host Git operations on 0.2.17 and keeps them enabled on local and 0.2.18', async () => {
    await applyLanguage('en')
    const rpc = patchGitRpc()
    const expectedOldReason = i18n.t('common:errors.hostTooOld', { host: 'OldBox' })

    try {
      for (const scenario of [
        { label: '0.2.17', projectPath: REMOTE_APP, version: '0.2.17', older: true },
        { label: 'local', projectPath: APP, version: null, older: false },
        { label: '0.2.18', projectPath: REMOTE_APP, version: '0.2.18', older: false },
      ] as const) {
        rpc.calls.length = 0
        seedStores()
        if (scenario.version) seedRemoteVersion(scenario.version)
        const baseStatus: GitStatus = {
          ...status(scenario.projectPath),
          head: { branch: 'main', oid: OID_1, detached: false },
          commits: [{ oid: OID_1, subject: 'recent', authoredAt: 1, pushed: false }],
        }
        useGitStore.setState({ status: { [scenario.projectPath]: baseStatus } })
        setGitPaneTab(`ops-${scenario.label}`, 'changes')
        const guard = mountGuard()

        try {
          // A. git.createBranchWorktree (new branch worktree checkbox in BranchSwitcherPanel)
          const switcher = render(
            <TooltipProvider delay={0}>
              <BranchSwitcherPanel
                status={baseStatus}
                open
                initialMode={{ kind: 'create' }}
                onClose={() => {}}
              />
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()
          const wtCheckbox = switcher.getByRole('checkbox', {
            name: i18n.t('git:switcher.putInNewWorktree'),
          })
          const wtDisabled =
            wtCheckbox.hasAttribute('disabled') ||
            wtCheckbox.getAttribute('aria-disabled') === 'true' ||
            wtCheckbox.hasAttribute('data-disabled')
          expect(wtDisabled, `${scenario.label} worktree checkbox`).toBe(scenario.older)
          switcher.unmount()

          // B. git.amendCommit (Amend menu item in CommitBox split button)
          const changesPane = render(
            <TooltipProvider delay={0}>
              <GitPane projectPath={scenario.projectPath} panel={`ops-${scenario.label}`} />
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()
          const commitMenuBtn = changesPane.container.querySelector<HTMLButtonElement>(
            '[data-git-commit-box] [aria-haspopup="menu"]',
          )
          expect(commitMenuBtn, `${scenario.label} commit split menu`).not.toBeNull()
          fireEvent.click(commitMenuBtn!)
          await settle()
          const amendItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (el) => el.textContent?.includes(i18n.t('git:commitAction.label.amend')),
          )
          expect(amendItem, `${scenario.label} amend item`).not.toBeUndefined()
          if (scenario.older) {
            expect(amendItem!.getAttribute('aria-disabled')).toBe('true')
            expect(amendItem!.textContent).toContain(expectedOldReason)
          } else {
            expect(amendItem!.getAttribute('aria-disabled')).not.toBe('true')
          }
          changesPane.unmount()

          // C. git.init (BranchTrayLink when folder is not a Git repository)
          const nonRepoStatus: GitStatus = { ...baseStatus, repo: null }
          useGitStore.setState({ status: { [scenario.projectPath]: nonRepoStatus } })
          const initView = render(
            <TooltipProvider delay={0}>
              <BranchTrayLink projectPath={scenario.projectPath} sessionId="running" />
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()
          const initBtn = initView.container.querySelector<HTMLButtonElement>('.kettu-branch--init')
          expect(initBtn, `${scenario.label} init git`).not.toBeNull()
          expect(initBtn!.disabled, `${scenario.label} init git native disabled`).toBe(false)
          expect(
            initBtn!.getAttribute('aria-disabled') === 'true',
            `${scenario.label} init git aria-disabled`,
          ).toBe(scenario.older)
          if (scenario.older) {
            expect(initBtn!.getAttribute('aria-description')).toContain(expectedOldReason)
            fireEvent.focus(initBtn!)
            await settle()
            expect(document.body.textContent).toContain(expectedOldReason)
            fireEvent.click(initBtn!)
            await settle()
            expect(useGitStore.getState().dialogs[scenario.projectPath]).toBeUndefined()
          }
          initView.unmount()

          // D. git.cherryPick, git.revert, git.createTag, git.compareWorkingTree, git.compareCommits
          useGitStore.setState({ status: { [scenario.projectPath]: baseStatus } })
          const noop = () => {}
          const singleMenu = render(
            <TooltipProvider delay={0}>
              <DropdownMenu open>
                <DropdownMenuContent>
                  <CommitContextMenuItems
                    commits={[MULTI_COMMITS[1]!]}
                    status={baseStatus}
                    scope="all"
                    headAncestors={new Set([OID_1])}
                    running={null}
                    onOpenDiff={noop}
                    onCompareFirstAndLast={noop}
                    onCompareWorkingTree={noop}
                    onCreateBranch={noop}
                    onCreateTag={noop}
                    onCherryPick={noop}
                    onRevert={noop}
                    onCopyIds={noop}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()
          for (const action of [
            'compare-working-tree',
            'create-tag',
            'cherry-pick',
            'revert',
          ] as const) {
            const item = document.querySelector<HTMLElement>(`[data-commit-action="${action}"]`)
            expect(item, `${scenario.label} ${action}`).not.toBeNull()
            if (scenario.older) {
              expect(item!.getAttribute('aria-disabled'), `${scenario.label} ${action}`).toBe(
                'true',
              )
              expect(item!.getAttribute('data-multiline'), `${scenario.label} ${action}`).toBe('')
              expect(item!.textContent, `${scenario.label} ${action}`).toContain(expectedOldReason)
            } else {
              expect(item!.getAttribute('aria-disabled'), `${scenario.label} ${action}`).not.toBe(
                'true',
              )
            }
          }
          singleMenu.unmount()

          const multiMenu = render(
            <TooltipProvider delay={0}>
              <DropdownMenu open>
                <DropdownMenuContent>
                  <CommitContextMenuItems
                    commits={MULTI_COMMITS}
                    status={baseStatus}
                    scope="all"
                    headAncestors={new Set([OID_1, OID_2])}
                    running={null}
                    onOpenDiff={noop}
                    onCompareFirstAndLast={noop}
                    onCompareWorkingTree={noop}
                    onCreateBranch={noop}
                    onCreateTag={noop}
                    onCherryPick={noop}
                    onRevert={noop}
                    onCopyIds={noop}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()
          const compareRange = document.querySelector<HTMLElement>(
            '[data-commit-action="compare-range"]',
          )
          expect(compareRange, `${scenario.label} compare-range`).not.toBeNull()
          if (scenario.older) {
            expect(compareRange!.getAttribute('aria-disabled')).toBe('true')
            expect(compareRange!.getAttribute('data-multiline')).toBe('')
            expect(compareRange!.textContent).toContain(expectedOldReason)
          } else {
            expect(compareRange!.getAttribute('aria-disabled')).not.toBe('true')
          }
          multiMenu.unmount()

          // E. git.continueOperation & git.abortOperation (BranchPopover when cherry-pick is in progress)
          const cherryPickStatus: GitStatus = {
            ...baseStatus,
            changes: { ...baseStatus.changes, conflicted: 0 },
            operation: { kind: 'cherry-pick', branch: 'main' },
          }
          useGitStore.setState({ status: { [scenario.projectPath]: cherryPickStatus } })
          const popover = render(
            <TooltipProvider delay={0}>
              <BranchPopover
                status={cherryPickStatus}
                pr={null}
                onClose={noop}
                onSwitch={noop}
                onHandOff={noop}
                onOpenPane={noop}
              />
            </TooltipProvider>,
            guard.rootOptions,
          )
          await settle()
          const continueBtn = [...popover.container.querySelectorAll('button')].find((b) =>
            b.textContent?.includes(i18n.t('git:pane.operation.continue')),
          )
          const abortBtn = [...popover.container.querySelectorAll('button')].find((b) =>
            b.textContent?.includes(i18n.t('git:pane.operation.abort')),
          )
          expect(continueBtn, `${scenario.label} continue`).not.toBeUndefined()
          expect(abortBtn, `${scenario.label} abort`).not.toBeUndefined()
          expect(continueBtn!.disabled, `${scenario.label} continue`).toBe(scenario.older)
          expect(abortBtn!.disabled, `${scenario.label} abort`).toBe(scenario.older)
          popover.unmount()

          guard.expectNoCrash(`Git ops ${scenario.label}`)
        } finally {
          guard.restore()
        }
      }
    } finally {
      rpc.restore()
    }
  })

  it('keeps controls enabled for status: null, missing version, and 0.0.0, while kept 0.2.17 gates on frame 1', async () => {
    await applyLanguage('en')
    const rpc = patchGitRpc()
    const expectedOldReason = i18n.t('common:errors.hostTooOld', { host: 'OldBox' })
    const repoStatus: GitStatus = {
      ...status(REMOTE_APP),
      head: { branch: 'main', oid: OID_1, detached: false },
    }
    const guard = mountGuard()

    try {
      // 1. status: null with empty kept -> enabled on frame 1 (no false gray-out).
      seedStores()
      useHostsStore.setState({ status: null, kept: [] })
      useGitStore.setState({ status: { [REMOTE_APP]: repoStatus } })
      setGitPaneTab('cold-unknown', 'history')
      const unknownView = render(
        <TooltipProvider delay={0}>
          <GitPane projectPath={REMOTE_APP} panel="cold-unknown" />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      expect(
        unknownView.container.querySelector<HTMLButtonElement>('[data-history-search-open]')
          ?.disabled,
      ).toBe(false)
      expect(
        unknownView.container.querySelector<HTMLButtonElement>('[data-history-scope]')?.disabled,
      ).toBe(false)
      unknownView.unmount()

      // 2. status: null with kept at 0.2.17 -> gated on frame 1 without flashing enabled.
      useHostsStore.setState({
        status: null,
        kept: [
          {
            id: REMOTE_HOST_ID,
            name: 'OldBox',
            platform: 'linux',
            version: '0.2.17',
            connection: { state: 'online', peer: true },
            lastOnlineAt: 1,
          },
        ],
      })
      const keptView = render(
        <TooltipProvider delay={0}>
          <GitPane projectPath={REMOTE_APP} panel="cold-kept" />
        </TooltipProvider>,
        guard.rootOptions,
      )
      setGitPaneTab('cold-kept', 'history')
      await settle()
      const keptScope = keptView.container.querySelector<HTMLButtonElement>('[data-history-scope]')
      expect(keptScope?.disabled).toBe(true)
      expect(keptScope?.getAttribute('title')).toContain(expectedOldReason)
      keptView.unmount()

      // 3. status with undefined version and dev 0.0.0 -> enabled.
      for (const ver of [undefined, '0.0.0'] as const) {
        seedStores()
        const hostStatus = useHostsStore.getState().status!
        useHostsStore.setState({
          status: {
            ...hostStatus,
            hosts: [
              ...(hostStatus.hosts ?? []).filter((h) => h.id !== REMOTE_HOST_ID),
              {
                id: REMOTE_HOST_ID,
                publicKey: 'key-dev',
                name: 'OldBox',
                platform: 'linux',
                version: ver ?? '',
                addresses: [],
                deviceName: 'OldBox',
                addedAt: 1,
                lastOnlineAt: 1,
                removed: false,
                connection: {
                  state: 'online',
                  peer: true,
                  features: [SESSION_EXISTING_WORKTREE_FEATURE],
                },
              },
            ],
          },
          kept: [],
        })
        useGitStore.setState({ status: { [REMOTE_APP]: repoStatus } })
        setGitPaneTab(`dev-${ver ?? 'none'}`, 'history')
        const view = render(
          <TooltipProvider delay={0}>
            <GitPane projectPath={REMOTE_APP} panel={`dev-${ver ?? 'none'}`} />
          </TooltipProvider>,
          guard.rootOptions,
        )
        await settle()
        expect(
          view.container.querySelector<HTMLButtonElement>('[data-history-search-open]')?.disabled,
        ).toBe(false)
        expect(
          view.container.querySelector<HTMLButtonElement>('[data-history-scope]')?.disabled,
        ).toBe(false)
        view.unmount()
      }

      guard.expectNoCrash('Cold-start and dev version gating')
    } finally {
      guard.restore()
      rpc.restore()
    }
  })

  it('preserves remembered commit action on local desktop while loading or conflicted', async () => {
    await applyLanguage('en')
    seedStores()
    setCommitAction(APP, 'push')
    const guard = mountGuard()
    const pushOpenLabel = i18n.t('git:commitAction.open.push')
    const pushExecLabel = i18n.t('git:commitAction.label.push')

    try {
      // 1. status === null (loading sub-repo in changes card) keeps remembered 'push' label.
      const loadingView = render(
        <TooltipProvider delay={0}>
          <CommitSplitButton
            projectPath={APP}
            status={null}
            pr={null}
            gh="ready"
            glab={null}
            variant="open"
            onAction={() => {}}
            onSelect={() => {}}
          />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      expect(loadingView.container.textContent).toContain(pushOpenLabel)
      loadingView.unmount()

      // 2. Conflicted local repository keeps remembered 'push' label while disabled.
      const conflictedStatus: GitStatus = {
        ...status(APP),
        upstream: { name: 'origin/main', ahead: 0, behind: 0 },
        remote: { name: 'origin', url: 'https://github.com/me/app.git', github: null },
        push: {
          kind: 'remote',
          remote: 'origin',
          github: null,
          branch: 'main',
          setUpstream: false,
        },
        changes: {
          staged: 0,
          unstaged: 1,
          untracked: 0,
          conflicted: 1,
          insertions: 1,
          deletions: 0,
        },
      }
      const conflictedView = render(
        <TooltipProvider delay={0}>
          <CommitSplitButton
            projectPath={APP}
            status={conflictedStatus}
            pr={null}
            gh="ready"
            glab={null}
            variant="execute"
            onAction={() => {}}
            onSelect={() => {}}
          />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      expect(conflictedView.container.textContent).toContain(pushExecLabel)
      conflictedView.unmount()
      guard.expectNoCrash('CommitSplitButton remembered action')
    } finally {
      setCommitAction(APP, 'commit')
      guard.restore()
    }
  })

  it('shows inline disabled reasons in file context menus and ignores Cmd+F on older narrow history', async () => {
    await applyLanguage('en')
    const rpc = patchGitRpc()
    const expectedOldReason = i18n.t('common:errors.hostTooOld', { host: 'OldBox' })
    seedStores()
    seedRemoteVersion('0.2.17')
    const repoStatus: GitStatus = {
      ...status(REMOTE_APP),
      head: { branch: 'main', oid: OID_1, detached: false },
    }
    useGitStore.setState({ status: { [REMOTE_APP]: repoStatus } })
    const guard = mountGuard()

    try {
      // 1. Narrow history on 0.2.17: Cmd+F is neither prevented nor opens search state.
      setGitPaneTab('cmdf-old', 'history')
      const narrow = render(
        <TooltipProvider delay={0}>
          <GitPane projectPath={REMOTE_APP} panel="cmdf-old" />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      const listEl = narrow.container.querySelector<HTMLElement>('[role="listbox"]')
      expect(listEl).not.toBeNull()
      const ev = new KeyboardEvent('keydown', {
        key: 'f',
        metaKey: true,
        cancelable: true,
        bubbles: true,
      })
      listEl!.dispatchEvent(ev)
      await settle()
      expect(ev.defaultPrevented).toBe(false)
      expect(narrow.container.querySelector('[data-git-history-filter]')).toBeNull()
      narrow.unmount()

      // 2. HistoryCommitDetails file context menu shows inline reason on Compare with working tree.
      const singleDetails = render(
        <TooltipProvider delay={0}>
          <HistoryCommitDetails
            projectPath={REMOTE_APP}
            status={repoStatus}
            commit={MULTI_COMMITS[0]!}
          />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await waitFor(() => {
        expect(
          singleDetails.container.querySelector('[data-history-file="shared.ts"]'),
        ).not.toBeNull()
      })
      fireEvent.contextMenu(
        singleDetails.container.querySelector('[data-history-file="shared.ts"]')!,
        { clientX: 20, clientY: 20 },
      )
      await settle()
      const wtItem = document.querySelector<HTMLElement>(
        '[data-file-action="compare-working-tree"]',
      )
      expect(wtItem).not.toBeNull()
      expect(wtItem!.getAttribute('aria-disabled')).toBe('true')
      expect(wtItem!.getAttribute('data-multiline')).toBe('')
      expect(wtItem!.textContent).toContain(expectedOldReason)
      singleDetails.unmount()

      // 3. HistoryMultiCommitDetails file context menu shows inline reason on Open diff.
      const multiDetails = render(
        <TooltipProvider delay={0}>
          <HistoryMultiCommitDetails
            projectPath={REMOTE_APP}
            status={repoStatus}
            commits={MULTI_COMMITS}
          />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await waitFor(() => {
        expect(
          multiDetails.container.querySelector('[data-history-file="shared.ts"]'),
        ).not.toBeNull()
      })
      fireEvent.contextMenu(
        multiDetails.container.querySelector('[data-history-file="shared.ts"]')!,
        { clientX: 20, clientY: 20 },
      )
      await settle()
      const openDiffItem = document.querySelector<HTMLElement>('[data-file-action="open-diff"]')
      expect(openDiffItem).not.toBeNull()
      expect(openDiffItem!.getAttribute('aria-disabled')).toBe('true')
      expect(openDiffItem!.getAttribute('data-multiline')).toBe('')
      expect(openDiffItem!.textContent).toContain(expectedOldReason)
      multiDetails.unmount()

      guard.expectNoCrash('File context menus and Cmd+F on older host')
    } finally {
      guard.restore()
      rpc.restore()
    }
  })

  it('refreshes Git init menu snapshot and reloads DiffPreview + diff stepper when host version upgrades', async () => {
    await applyLanguage('en')
    const rpc = patchGitRpc()
    const expectedOldReason = i18n.t('common:errors.hostTooOld', { host: 'OldBox' })
    seedStores()
    const guard = mountGuard()

    function MenuProbe() {
      const snap = useFrontGitMenuSnapshot()
      return <span data-menu-init={String(snap.state.init)} />
    }

    try {
      // 1. git-menu init state refreshes reactively when useHostsStore updates from 0.2.17 -> 0.2.18.
      seedRemoteVersion('0.2.17')
      const nonRepoStatus: GitStatus = { ...status(REMOTE_APP), repo: null }
      useProjectsStore.setState({
        projects: [
          {
            path: REMOTE_APP,
            name: 'app',
            missing: false,
            lastOpenedAt: 1,
            pinnedAt: null,
            archivedAt: null,
            order: null,
          },
        ],
      })
      const remoteSessionId = `kettu-host:${REMOTE_HOST_ID}:remote-init-sess`
      useSessionsStore.getState().setAll([
        {
          ...useSessionsStore.getState().byId.running!,
          id: remoteSessionId,
          projectPath: REMOTE_APP,
        },
      ])
      useGitStore.setState({ status: { [REMOTE_APP]: nonRepoStatus } })
      useViewStore.setState((s) => ({ ...s, settings: { ...s.settings, open: false } }))
      openSession(remoteSessionId, REMOTE_APP)

      const menuView = render(<MenuProbe />, guard.rootOptions)
      await settle()
      expect(
        menuView.container.querySelector('[data-menu-init]')?.getAttribute('data-menu-init'),
      ).toBe('false')

      act(() => seedRemoteVersion('0.2.18'))
      await waitFor(() => {
        expect(
          menuView.container.querySelector('[data-menu-init]')?.getAttribute('data-menu-init'),
        ).toBe('true')
      })
      menuView.unmount()

      // 2. DiffPreview + useDiffFiles: kept 0.2.17 -> stays 0.2.17 (no re-read) -> becomes 0.2.18 (re-reads once).
      rpc.calls.length = 0
      useFilesStore.setState({ diffs: {} })
      useHostsStore.setState({
        status: null,
        kept: [
          {
            id: REMOTE_HOST_ID,
            name: 'OldBox',
            platform: 'linux',
            version: '0.2.17',
            connection: { state: 'online', peer: true },
            lastOnlineAt: 1,
          },
        ],
      })
      const repoStatus: GitStatus = {
        ...status(REMOTE_APP),
        head: { branch: 'main', oid: OID_1, detached: false },
      }
      useGitStore.setState({ status: { [REMOTE_APP]: repoStatus } })

      const diffTab = {
        kind: 'diff' as const,
        id: `diff:${OID_2}:${OID_1}:shared.ts`,
        path: 'shared.ts',
        oldPath: null,
        ref: OID_1,
        baseRef: OID_2,
        projectFile: 'shared.ts',
        repoPath: REMOTE_APP,
        preview: false,
      }

      const preview = render(
        <TooltipProvider delay={0}>
          <DiffPreview projectPath={REMOTE_APP} tab={diffTab} />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      expect(preview.container.textContent).toContain(expectedOldReason)
      expect(rpc.calls.filter((c) => c.method === 'git.fileDiff')).toHaveLength(0)
      expect(rpc.calls.filter((c) => c.method === 'git.compareCommits')).toHaveLength(0)

      // Host status arrives still at 0.2.17: stays unsupported without re-reading.
      act(() => seedRemoteVersion('0.2.17'))
      await settle()
      expect(rpc.calls.filter((c) => c.method === 'git.fileDiff')).toHaveLength(0)
      expect(rpc.calls.filter((c) => c.method === 'git.compareCommits')).toHaveLength(0)

      // Host upgrades to 0.2.18: DiffPreview re-reads git.fileDiff and diff-stepper runs git.compareCommits.
      act(() => seedRemoteVersion('0.2.18'))
      await waitFor(() => {
        expect(
          rpc.calls.filter((c) => c.method === 'git.fileDiff' && c.params.baseRef === OID_2).length,
        ).toBe(1)
        expect(rpc.calls.filter((c) => c.method === 'git.compareCommits').length).toBe(1)
      })
      preview.unmount()

      guard.expectNoCrash('Reactive git-menu and DiffPreview recovery')
    } finally {
      guard.restore()
      rpc.restore()
    }
  })
})
