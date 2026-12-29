import { expect, it, vi } from 'vitest'
import { ProjectGate, type ProjectGateHost } from './project-gate'

it('batches folder checks and skips sessions that changed during realpath', async () => {
  const projectConfigSkipped = { folder: '/project', settings: true, mcpCount: 0 }
  const session = (id: string) => ({
    id,
    record: { agentId: 'codex', projectPath: '/project', worktree: { path: `/trees/${id}` } },
    thread: { session: { projectConfigSkipped } },
    connection: {},
  })
  const live = new Map(['replaced', 'moved', 'a', 'b'].map((id) => [id, session(id)]))
  const released: string[] = []
  const updated: string[] = []
  const projectOf = (folder: string) => (folder.startsWith('/trees/') ? '/project' : null)
  const worktreeProject = vi.fn(projectOf)
  const worktreeProjectLookup = vi.fn(() => projectOf)
  const gate = new ProjectGate({
    deps: {
      platform: 'linux',
      realpath: async (folder: string) => {
        if (folder === '/trees/replaced') live.set('replaced', session('replaced'))
        if (folder === '/trees/moved') live.get('moved')!.record.worktree.path = '/elsewhere'
        return folder
      },
      projectMcp: { reset: () => true, hasAnySkipped: () => true, hasSkipped: () => false },
    },
    live,
    worktreeProject,
    worktreeProjectLookup,
    canReopen: () => true,
    refreshRelease: ({ id }: { id: string }) => released.push(id),
    update: ({ id }: { id: string }) => updated.push(id),
  } as unknown as ProjectGateHost)
  gate.resetProjectConfigFolder('/project')
  await vi.waitFor(() => {
    expect(released).toContain('b')
    expect(updated).toContain('b')
  })
  expect(worktreeProject).not.toHaveBeenCalled()
  expect(worktreeProjectLookup.mock.calls.length).toBeLessThanOrEqual(2)
  expect(released).toEqual(['a', 'b'])
  expect(updated).toEqual(['a', 'b'])
})
