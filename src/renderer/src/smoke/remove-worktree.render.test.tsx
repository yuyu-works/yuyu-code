import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { GitStatus } from '@shared/git'
import { PortRequestError } from '@shared/port-rpc'
import type { TaskSummary } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { Dialog, DialogContent } from '@renderer/components/ui/dialog'
import { NewBranchForm } from '@renderer/features/git/git-dialogs'
import { DeleteTasksDialog } from '@renderer/features/tasks/delete-task-dialog'
import { RemoveWorktreeDialog } from '@renderer/features/worktrees/remove-worktree-dialog'
import { Toaster } from '@renderer/components/ui/toast'
import {
  askRemoveWorktree,
  closeRemoval,
  toastRemoval,
  type Inspected,
} from '@renderer/features/worktrees/remove-worktree-model'
import { forgetHostSessions, learnTaskHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { syncHostPlatforms } from '@renderer/stores/host-platforms'
import { applyLanguage } from '@renderer/lib/i18n'
import { useGitStore } from '@renderer/stores/git'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { removeLeft } from '@renderer/features/tasks/left-worktrees'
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
  switchStatus = null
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

describe('cancelling a hidden work warning', () => {
  const calls: unknown[][] = []
  const tasks = ['first', 'second', 'third'].map(
    (id) => ({ id, title: id, worktreePath: TREE + id, steps: [] }) as unknown as TaskSummary,
  )
  const inspectedTasks: string[] = []
  const overlays = () =>
    [...document.querySelectorAll('[data-kettu-protected="overlay"]')].map(
      (el) => el.shadowRoot as unknown as HTMLElement,
    )

  beforeEach(() => {
    applyLanguage('en')
    calls.length = 0
    inspectedTasks.length = 0
    const api = window.kettu as unknown as Record<string, unknown>
    const terminals = api.terminals
    api.terminals = { request: async () => [] }
    api.agents = {
      request: async (method: string, params: { taskId: string; expected: Inspected }) => {
        const { taskId } = params
        if (method === 'tasks.leftWorktrees') {
          inspectedTasks.push(taskId)
          return [
            { lane: 'own', path: TREE + taskId, branch: taskId, holds: [], state: inspected({}) },
          ]
        }
        if (method === 'tasks.delete') {
          calls.push([method, taskId])
          return
        }
        if (method !== 'worktrees.remove' && method !== 'tasks.removeWorktree') {
          return request(method, params)
        }
        calls.push([method, taskId, params.expected.hiddenWork])
        if (taskId === 'first') return { task: tasks[0] }
        if (taskId === 'partial') {
          return {
            task: { ...tasks[0], id: taskId },
            removedPaths: [TREE + '/clean'],
            kept: [{ repo: '/project/dirty', path: TREE + '/dirty', why: 'uncommitted', count: 1 }],
          }
        }
        throw new PortRequestError({
          code: 'conflict',
          message: 'Unpushed commits',
          data: { hiddenWork: 'review' },
        })
      },
    }
    return () => {
      api.terminals = terminals
    }
  })

  async function cancelWarning() {
    await settle()
    const warning = overlays().find((el) => el.textContent?.includes('Unpushed commits'))!
    act(() => within(warning).getByRole('button', { name: 'Cancel' }).click())
    await settle()
  }

  it('keeps the original removal available without rechecking or retrying', async () => {
    const { page } = await ask(inspected({}))
    const remove = () =>
      page.getByRole<HTMLButtonElement>('button', { name: 'Delete worktree only' })
    act(() => remove().click())
    await cancelWarning()
    expect(calls).toEqual([['worktrees.remove', undefined, '']])
    expect(page.queryAllByRole('alert')).toHaveLength(0)
    expect(remove().disabled).toBe(false)
  })

  it('ignores a late cleanup view after a task removal event', async () => {
    const task = tasks[0]!
    const api = window.kettu as unknown as Record<string, unknown>
    api.agents = {
      request: async () => {
        useTasksStore.getState().removed(task.id)
        return { task }
      },
    }
    await removeLeft(
      {
        task,
        lane: 'own',
        path: TREE,
        branch: 'own',
        holds: [],
        hostId: null,
        state: inspected({}),
      },
      [],
    )
    expect(useTasksStore.getState().views[task.id]).toBeUndefined()
    expect(useTasksStore.getState().summaries[task.id]).toBeUndefined()
  })

  it('stops before deleting the current task and retains only pending tasks', async () => {
    const close = vi.fn()
    render(
      <TooltipProvider>
        <DeleteTasksDialog tasks={tasks} open onOpenChange={close} />
      </TooltipProvider>,
    )
    await settle()
    const page = within(overlays()[0]!)
    const box = overlays()[0]!.querySelector<HTMLInputElement>('input[type=checkbox]')!
    act(() => box.click())
    await settle()
    act(() => page.getByRole('button', { name: 'Delete with worktrees' }).click())
    await cancelWarning()
    expect(calls).toEqual([
      ['tasks.removeWorktree', 'first', ''],
      ['tasks.delete', 'first'],
      ['tasks.removeWorktree', 'second', ''],
    ])
    expect(inspectedTasks).toEqual(['first', 'second', 'third', 'second', 'third'])
    expect(close).not.toHaveBeenCalled()
    expect(page.queryAllByRole('alert')).toHaveLength(0)
  })

  it('never redirects a reviewed remote worktree to this computer after disconnect', async () => {
    const api = window.kettu as unknown as Record<string, unknown>
    const original = api.hosts
    const task = { ...tasks[0]!, id: 'partial' }
    const remote = vi.fn(async (_host: string, method: string) => {
      if (method !== 'tasks.leftWorktrees') throw new Error('Disconnected')
      return [{ lane: 'own', path: TREE, branch: task.id, holds: [], state: inspected({}) }]
    })
    try {
      api.hosts = { request: remote }
      learnTaskHost(task.id, 'other')
      render(
        <TooltipProvider>
          <DeleteTasksDialog tasks={[task]} open onOpenChange={() => {}} />
        </TooltipProvider>,
      )
      await settle()
      expect(remote.mock.calls[0]?.slice(0, 2)).toEqual(['other', 'tasks.leftWorktrees'])
      const page = within(overlays()[0]!)
      const box = overlays()[0]!.querySelector<HTMLInputElement>('input[type=checkbox]')!
      act(() => box.click())
      await settle()
      forgetHostSessions('other')
      act(() => page.getByRole('button', { name: 'Delete with worktrees' }).click())
      await settle()
      expect(calls).toEqual([])
      expect(inspectedTasks).toEqual([])
      expect(page.getByRole('alert')).toBeTruthy()
    } finally {
      api.hosts = original
      learnTaskHost(task.id, null)
    }
  })

  it('names both removed and retained folders after partial worktree removal', async () => {
    const task = { ...tasks[0]!, id: 'partial' }
    render(
      <TooltipProvider>
        <DeleteTasksDialog tasks={[task]} open onOpenChange={() => {}} />
      </TooltipProvider>,
    )
    await settle()
    const page = within(overlays()[0]!)
    const box = overlays()[0]!.querySelector<HTMLInputElement>('input[type=checkbox]')!
    act(() => box.click())
    await settle()
    act(() => page.getByRole('button', { name: 'Delete with worktrees' }).click())
    await settle()
    const message = page.getByRole('alert').textContent
    expect(message).toContain(TREE + '/clean')
    expect(message).toContain(TREE + '/dirty')
    expect(message).toContain('1 uncommitted file')
    expect(calls).toEqual([['tasks.removeWorktree', 'partial', '']])
  })
})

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
