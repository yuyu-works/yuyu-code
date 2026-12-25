import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { GitStatus } from '@shared/git'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { Dialog, DialogContent } from '@renderer/components/ui/dialog'
import { NewBranchForm } from '@renderer/features/git/git-dialogs'
import { RemoveWorktreeDialog } from '@renderer/features/worktrees/remove-worktree-dialog'
import {
  askRemoveWorktree,
  closeRemoval,
  type Inspected,
} from '@renderer/features/worktrees/remove-worktree-model'
import { applyLanguage } from '@renderer/lib/i18n'
import { useGitStore } from '@renderer/stores/git'
import { useSessionsStore } from '@renderer/stores/sessions'
import { seedStores, settle } from './fixtures'

const TREE = '/Users/me/.kettu/worktrees/topic'
const HEAD = 'abc1234'.padEnd(40, '0')
const OTHER_HEAD = 'def5678'.padEnd(40, '0')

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
let switchError: unknown = null
let switchStatus: GitStatus | null = null

function request(method: string, params: unknown): Promise<unknown> {
  if (method === 'worktrees.inspect') return Promise.resolve(answers.shift())
  if (method === 'git.switchBranch') {
    switched.push(params)
    if (switchError !== null) {
      const error = switchError
      switchError = null
      switchStatus = null
      return Promise.reject(error)
    }
    const status = switchStatus ?? SWITCHED
    switchStatus = null
    return Promise.resolve({ status, log: '' })
  }
  return new Promise(() => {})
}

beforeEach(async () => {
  answers = []
  switched = []
  switchError = null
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
    removeKeepBranch: 'Delete worktree only',
    branch: 'New branch…',
    from: 'Starts from abc1234',
    fromOther: 'Starts from def5678',
    moved: 'The worktree moved away from abc1234, so no branch was created.',
    keptBranch: 'Branch fix/loose was created and kept',
    wrongCommit:
      'Branch fix/loose was created at def5678 instead of abc1234; the original commits are still not on any branch.',
    unverifiedCommit:
      'Couldn’t confirm branch fix/loose was created at abc1234; the original commits may still not be on any branch.',
    checkAgain: 'Check again',
    name: 'Name',
    create: 'Create branch',
  },
  {
    locale: 'zh-CN',
    unpushed: '1 个提交还没推送。它们留在分支上，分支会保留。',
    loose: '2 个提交不在任何分支上。先给它们新建分支，才能删除工作树。',
    after: '3 个提交还没推送。它们留在分支上，分支会保留。',
    remove: '删除工作树',
    removeKeepBranch: '只删工作树',
    branch: '新建分支…',
    from: '从 abc1234 开始',
    fromOther: '从 def5678 开始',
    moved: '工作树已离开 abc1234，没有新建分支。',
    keptBranch: '分支 fix/loose 已经建出并留在仓库里',
    wrongCommit:
      '分支 fix/loose 建在了另一个提交 def5678 上，而不是 abc1234，原来那个提交还不在任何分支上。',
    unverifiedCommit:
      '无法确认分支 fix/loose 建在了 abc1234 上，原来那个提交可能还不在任何分支上。',
    checkAgain: '重新检查',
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
    expect(switched).toEqual([
      { projectPath: TREE, branch: 'fix/loose', create: true, expectedHead: HEAD },
    ])

    // With the commits on a branch it reads as ever, and the worktree can go.
    expect(root.textContent).not.toContain(text.loose)
    expect(root.textContent).toContain(text.after)
    expect(page.queryByRole('button', { name: text.remove })).not.toBeNull()
  })

  it('re-inspects and keeps deletion blocked when HEAD moved before branch creation (#1222)', async () => {
    const { root, page } = await ask(
      inspected({ unpushed: 3, unsavedHead: true, loose: { count: 2, head: HEAD } }),
    )
    act(() => page.getByRole('button', { name: text.branch }).click())
    await settle()
    fireEvent.change(page.getByLabelText(text.name), { target: { value: 'fix/loose' } })
    switchError = Object.assign(new Error('HEAD moved'), { code: 'conflict' })
    answers.push(
      inspected({ unpushed: 3, unsavedHead: true, loose: { count: 2, head: OTHER_HEAD } }),
    )
    act(() => page.getByRole('button', { name: text.create }).click())
    await settle()

    expect(switched).toEqual([
      { projectPath: TREE, branch: 'fix/loose', create: true, expectedHead: HEAD },
    ])
    expect(root.textContent).toContain(text.moved)
    expect(root.textContent).toContain(text.loose)
    expect(page.queryByRole('button', { name: text.remove })).toBeNull()

    // Opening New branch again starts from the freshly inspected commit.
    act(() => page.getByRole('button', { name: text.branch }).click())
    await settle()
    expect(root.textContent).toContain(text.fromOther)
  })

  it('blocks direct deletion after refusal even if the re-inspected HEAD has no loose commits (#1222)', async () => {
    const { root, page } = await ask(
      inspected({ unpushed: 2, unsavedHead: true, loose: { count: 2, head: HEAD } }),
    )
    act(() => page.getByRole('button', { name: text.branch }).click())
    await settle()
    fireEvent.change(page.getByLabelText(text.name), { target: { value: 'fix/loose' } })
    switchError = Object.assign(new Error('HEAD moved'), { code: 'conflict' })
    answers.push(inspected({ unpushed: 0 }))
    act(() => page.getByRole('button', { name: text.create }).click())
    await settle()

    expect(root.textContent).toContain(text.moved)
    expect(page.queryByRole('button', { name: text.remove })).toBeNull()
    expect(page.queryByRole('button', { name: text.checkAgain })).not.toBeNull()
  })

  it('reports the kept branch and blocks direct deletion when rollback failed (#1222)', async () => {
    const { root, page } = await ask(
      inspected({ unpushed: 2, unsavedHead: true, loose: { count: 2, head: HEAD } }),
    )
    act(() => page.getByRole('button', { name: text.branch }).click())
    await settle()
    fireEvent.change(page.getByLabelText(text.name), { target: { value: 'fix/loose' } })
    switchError = Object.assign(new Error('HEAD moved but branch fix/loose stayed'), {
      code: 'conflict',
      data: { branchKept: 'fix/loose' },
    })
    answers.push(inspected({ unpushed: 0 }))
    act(() => page.getByRole('button', { name: text.create }).click())
    await settle()

    expect(root.textContent).toContain(text.keptBranch)
    expect(root.textContent).not.toContain(text.moved)
    expect(page.queryByRole('button', { name: text.remove })).toBeNull()
    expect(page.queryByRole('button', { name: text.checkAgain })).not.toBeNull()
  })

  it('blocks deletion when an older host creates the branch at another commit (#1222)', async () => {
    const { root, page } = await ask(
      inspected({ unpushed: 2, unsavedHead: true, loose: { count: 2, head: HEAD } }),
    )
    act(() => page.getByRole('button', { name: text.branch }).click())
    await settle()
    fireEvent.change(page.getByLabelText(text.name), { target: { value: 'fix/loose' } })
    switchStatus = {
      ...SWITCHED,
      head: { branch: 'fix/loose', oid: OTHER_HEAD, detached: false },
    }
    answers.push(inspected({ unpushed: 0 }))
    act(() => page.getByRole('button', { name: text.create }).click())
    await settle()

    expect(switched).toEqual([
      { projectPath: TREE, branch: 'fix/loose', create: true, expectedHead: HEAD },
    ])
    expect(answers).toHaveLength(0)
    expect(root.textContent).toContain(text.wrongCommit)
    expect(root.textContent).not.toContain(text.moved)
    expect(page.queryByRole('button', { name: text.remove })).toBeNull()
    expect(page.queryByRole('button', { name: text.removeKeepBranch })).toBeNull()
    expect(page.queryByRole('button', { name: text.checkAgain })).not.toBeNull()
  })

  it('blocks deletion when branch creation returns no head oid to verify (#1222)', async () => {
    const { root, page } = await ask(
      inspected({ unpushed: 2, unsavedHead: true, loose: { count: 2, head: HEAD } }),
    )
    act(() => page.getByRole('button', { name: text.branch }).click())
    await settle()
    fireEvent.change(page.getByLabelText(text.name), { target: { value: 'fix/loose' } })
    switchStatus = {
      ...SWITCHED,
      head: { branch: 'fix/loose', oid: null, detached: false },
    }
    answers.push(inspected({ unpushed: 0 }))
    act(() => page.getByRole('button', { name: text.create }).click())
    await settle()

    expect(answers).toHaveLength(0)
    expect(root.textContent).toContain(text.unverifiedCommit)
    expect(page.queryByRole('button', { name: text.remove })).toBeNull()
    expect(page.queryByRole('button', { name: text.removeKeepBranch })).toBeNull()
    expect(page.queryByRole('button', { name: text.checkAgain })).not.toBeNull()
  })

  it('keeps the plain Git-pane NewBranchForm unchanged without expectedHead', async () => {
    const view = render(
      <TooltipProvider>
        <Dialog open>
          <DialogContent>
            <NewBranchForm
              status={{
                projectPath: TREE,
                head: { branch: 'main', oid: HEAD, detached: false },
              }}
              onClose={() => {}}
            />
          </DialogContent>
        </Dialog>
      </TooltipProvider>,
    )
    await settle()
    fireEvent.change(view.getByLabelText(text.name), { target: { value: 'feat/plain' } })
    act(() => view.getByRole('button', { name: text.create }).click())
    await settle()

    expect(switched).toEqual([{ projectPath: TREE, branch: 'feat/plain', create: true }])
  })
})
