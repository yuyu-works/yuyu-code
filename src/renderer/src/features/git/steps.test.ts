import { expect, it, vi } from 'vitest'
import { pushNow } from './steps'

const { push, state, tags } = vi.hoisted(() => ({
  push: vi.fn(),
  tags: vi.fn(),
  state: { status: {} as Record<string, unknown>, running: {}, checkingPush: {}, currentPr: {} },
}))

vi.mock('@renderer/lib/host', () => ({ host: tags }))
vi.mock('@renderer/lib/i18n', () => ({ i18n: { t: (key: string) => key } }))
vi.mock('@renderer/components/ui/toast', () => ({ toast: vi.fn() }))
vi.mock('@renderer/features/session/open-link', () => ({}))
vi.mock('@renderer/features/split/layout', () => ({}))
vi.mock('@renderer/lib/session-folder', () => ({}))
vi.mock('@renderer/stores/sessions', () => ({}))
vi.mock('@renderer/stores/view', () => ({}))
vi.mock('./pane/open-pane', () => ({}))
vi.mock('./results', () => ({ successNote: () => ({ key: 'pushed' }) }))
vi.mock('@renderer/lib/workflow-host-save', () => ({}))
vi.mock('@renderer/lib/host-paths', () => ({}))
vi.mock('@renderer/stores/git', () => ({
  useGitStore: { getState: () => state },
  setCheckingPush: vi.fn(),
  runGitOperation: push,
}))

it.each([
  ['stale', true],
  ['new commit', true],
  ['missing status', true],
  ['different branch', false],
  ['different target', false],
] as const)('after checking tags handles %s', async (change, expected) => {
  const path = '/repo'
  const head = { branch: 'feature', oid: 'a' }
  const target = { kind: 'remote', remote: 'origin', branch: 'feature', setUpstream: false }
  const status = { head, push: target, stale: change === 'stale', defaultBranch: 'main' }
  state.status[path] = status
  tags.mockImplementationOnce(async () => {
    state.status[path] =
      change === 'missing status'
        ? undefined
        : {
            ...status,
            head: {
              branch: change === 'different branch' ? 'other' : head.branch,
              oid: change === 'new commit' ? 'b' : head.oid,
            },
            push: change === 'different target' ? { ...target, remote: 'other' } : target,
          }
    return []
  })
  push.mockReset().mockResolvedValue({ status })
  expect(await pushNow(path)).toBe(expected)
  expect(push).toHaveBeenCalledTimes(expected ? 1 : 0)
})
