import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { GitStatus } from '@shared/git'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { RemoveWorktreeDialog } from '@renderer/features/worktrees/remove-worktree-dialog'
import { Toaster } from '@renderer/components/ui/toast'
import {
  askRemoveWorktree,
  closeRemoval,
  toastRemoval,
  type Inspected,
} from '@renderer/features/worktrees/remove-worktree-model'
import { onHost } from '@renderer/lib/host-paths'
import { syncHostPlatforms } from '@renderer/stores/host-platforms'
import { applyLanguage } from '@renderer/lib/i18n'
import { useGitStore } from '@renderer/stores/git'
import { useSessionsStore } from '@renderer/stores/sessions'
import { seedStores, settle } from './fixtures'

const TREE = '/Users/me/.kettu/worktrees/topic'
const HEAD = 'abc1234'.padEnd(40, '0')

// happy-dom rejects a promise nobody waits for when an animation is cancelled.
MotionGlobalConfig.skipAnimations = true

function inspected(over: Partial<Inspected>): Inspected {
  return {
    exists: true,
    branchExists: true,
    head: 'f'.repeat(40),
    uncommitted: 0,
    unpushed: 0,
    merged: false,
    others: [],
    ...over,
  }
}

const SWITCHED: GitStatus = {
  projectPath: TREE,
  repo: { root: TREE, gitDir: `${TREE}/.git` },
  head: { branch: 'fix/loose', oid: HEAD, detached: false },
  upstream: null,
  base: null,
  changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 },
  operation: null,
  commits: [],
  remote: null,
  defaultBranch: 'main',
  push: null,
  lastFetchedAt: null,
  updatedAt: 1,
  stale: false,
}

let answers: Inspected[] = []
let switched: unknown[] = []

function request(method: string, params: unknown): Promise<unknown> {
  if (method === 'worktrees.inspect') return Promise.resolve(answers.shift())
  if (method === 'git.switchBranch') {
    switched.push(params)
    return Promise.resolve({ status: SWITCHED, log: '' })
  }
  return new Promise(() => {})
}

beforeEach(async () => {
  answers = []
  switched = []
  const api = window.kettu as unknown as Record<string, unknown>
  api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, key) => (key === 'request' ? request : () => () => {}),
  })
  seedStores()
  useGitStore.setState({ status: {} })
  await settle()
})

afterEach(() => {
  act(() => closeRemoval())
  cleanup()
})

/** Asks about the worktree of a session, and returns what the question's own shadow root holds. */
async function ask(first: Inspected) {
  answers.push(first)
  render(
    <TooltipProvider>
      <RemoveWorktreeDialog />
    </TooltipProvider>,
  )
  const worktree = { path: TREE, branch: 'kettu/topic', base: 'main', state: 'ready' }
  const summary = useSessionsStore.getState().byId.running!
  act(() => void askRemoveWorktree({ ...summary, worktree } as SessionSummary))
  await settle()
  const root = document.querySelector('[data-kettu-protected="overlay"]')!.shadowRoot!
  return { root, page: within(root as unknown as HTMLElement) }
}

describe.each([
  {
    locale: 'en',
    unpushed: '1 commit isn’t pushed. It stays on the branch, which is kept.',
    loose:
      '2 commits aren’t on any branch. Create a branch for them before you delete the worktree.',
    after: '3 commits aren’t pushed. They stay on the branch, which is kept.',
    remove: 'Delete worktree',
    branch: 'New branch…',
    from: 'Starts from abc1234',
    name: 'Name',
    create: 'Create branch',
  },
  {
    locale: 'zh-CN',
    unpushed: '1 个提交还没推送。它们留在分支上，分支会保留。',
    loose: '2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。',
    after: '3 个提交还没推送。它们留在分支上，分支会保留。',
    remove: '删除工作树',
    branch: '新建分支…',
    from: '从 abc1234 开始',
    name: '名称',
    create: '新建分支',
  },
] as const)('removing a worktree ($locale)', (text) => {
  beforeEach(() => applyLanguage(text.locale))

  it('says that unpushed commits stay on their branch', async () => {
    const { root, page } = await ask(inspected({ unpushed: 1 }))
    expect(root.textContent).toContain(text.unpushed)
    expect(page.queryByRole('button', { name: text.remove })).not.toBeNull()
    expect(page.queryByRole('button', { name: text.branch })).toBeNull()
  })

  it('asks for a branch first when commits are on none (#967)', async () => {
    const { root, page } = await ask(
      inspected({ unpushed: 3, unsavedHead: true, loose: { count: 2, head: HEAD } }),
    )
    expect(root.textContent).toContain(text.loose)
    expect(root.textContent).toContain(text.unpushed)
    expect(page.queryByRole('button', { name: text.remove })).toBeNull()

    act(() => page.getByRole('button', { name: text.branch }).click())
    await settle()
    expect(root.textContent).toContain(text.from)
    fireEvent.change(page.getByLabelText(text.name), { target: { value: 'fix/loose' } })
    answers.push(inspected({ unpushed: 3, unsavedHead: true }))
    act(() => page.getByRole('button', { name: text.create }).click())
    await settle()
    expect(switched).toEqual([{ projectPath: TREE, branch: 'fix/loose', create: true }])

    // With the commits on a branch it reads as ever, and the worktree can go.
    expect(root.textContent).not.toContain(text.loose)
    expect(root.textContent).toContain(text.after)
    expect(page.queryByRole('button', { name: text.remove })).not.toBeNull()
  })

  it('keeps branch unpushed count separate when the host also reports unsaved detached commits', async () => {
    const { root, page } = await ask(
      inspected({
        unpushed: 1,
        unsavedHead: true,
        unsaved: { branch: null, count: 2, commits: [{ oid: HEAD, subject: 'wip' }] },
        loose: { count: 2, head: HEAD },
      }),
    )
    expect(root.textContent).toContain(text.loose)
    expect(root.textContent).toContain(text.unpushed)
    expect(root.textContent).not.toContain('wip')
    expect(page.queryByRole('button', { name: text.remove })).toBeNull()
    expect(page.queryByRole('button', { name: text.branch })).not.toBeNull()
  })
})

describe('toastRemoval recover command quoting', () => {
  const originalClipboard = navigator.clipboard

  afterEach(() => {
    vi.restoreAllMocks()
    syncHostPlatforms({})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    })
  })

  async function copiedCommand(repo: string, ref: string): Promise<string> {
    await applyLanguage('en')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    render(<Toaster />)
    act(() => {
      toastRemoval({
        text: 'Removed worktree',
        saved: [{ repo, ref, count: 1, until: Date.now() + 86_400_000 }],
      })
    })
    await settle()
    const button = document.querySelector<HTMLButtonElement>('button')
    if (!button) throw new Error('Expected copy recover button in toast')
    act(() => button.click())
    await settle()
    expect(writeText).toHaveBeenCalledTimes(1)
    return String(writeText.mock.calls[0]![0])
  }

  it('single-quotes shell metacharacters in repo path and ref on POSIX hosts', async () => {
    const command = await copiedCommand("/tmp/$(id)/a'b", 'abc123; echo pwn')
    expect(command).toBe("git -C '/tmp/$(id)/a'\\''b' branch recovered 'abc123; echo pwn'")
    expect(command).not.toContain('"')
  })

  it('uses PowerShell single-quote escaping on Windows hosts', async () => {
    const winHost = '0'.repeat(32)
    syncHostPlatforms({ [winHost]: 'win32' })
    const command = await copiedCommand(
      onHost(winHost, "C:\\Users\\$(id)\\O'Neil"),
      'abc123; whoami',
    )
    expect(command).toBe("git -C 'C:\\Users\\$(id)\\O''Neil' branch recovered 'abc123; whoami'")
    expect(command).not.toContain('"')
  })
})
