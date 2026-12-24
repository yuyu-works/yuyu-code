import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotRequest } from '@shared/bots'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { TaskRow } from '@renderer/features/bots/bot-panel'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { mountGuard, seedStores, settle } from './fixtures'

const request = (status: 'running' | 'queued', changes: Partial<BotRequest> = {}): BotRequest =>
  ({
    id: `request-${status}`,
    botId: 'release-bot',
    title: 'Review the release notes',
    prompt: 'Review the release notes',
    source: { kind: 'main' },
    targetHostId: null,
    targetHostName: 'This Mac',
    targetPlatform: 'darwin',
    projectPath: '/Users/me/code/app',
    projectName: 'app',
    agentId: 'codex',
    model: null,
    scope: { level: 'read', web: false },
    worktree: true,
    branch: null,
    sessionId: 'running',
    status,
    summary: null,
    error: null,
    dedupKey: null,
    createdAt: 1,
    updatedAt: 1,
    startedAt: status === 'running' ? 1 : null,
    endedAt: null,
    archivedAt: null,
    delivery: null,
    ...changes,
  }) as BotRequest

const actions = () => ({
  busy: null,
  restart: vi.fn(),
  cancel: vi.fn(),
  cleanup: vi.fn(),
  moveToFront: vi.fn(),
  move: vi.fn(),
  moveTargets: vi.fn(() => []),
  archive: vi.fn(),
  deliver: vi.fn(),
  open: vi.fn(),
  openChat: vi.fn(),
  copy: vi.fn(),
})

let guard: ReturnType<typeof mountGuard>

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  guard.restore()
  useBotsStore.setState({ requestsById: {} })
})

async function show(item: BotRequest, position?: number) {
  const bot = useBotsStore.getState().byId['release-bot']!
  const taskActions = actions()
  const onOpen = vi.fn()
  const { container } = render(
    <TooltipProvider>
      <TaskRow
        bot={bot}
        request={item}
        now={2}
        offline={null}
        position={position}
        onOpen={onOpen}
        actions={taskActions}
      />
    </TooltipProvider>,
    guard.rootOptions,
  )
  await settle()
  return { container, taskActions, onOpen }
}

describe('Bot task quick actions', () => {
  it('keeps cancel actions out of running and queued task rows (#1380)', async () => {
    const running = await show(request('running'))
    expect(
      [...running.container.querySelectorAll('.kbp-q2a')].map((button) => button.textContent),
    ).toEqual(['Details', 'Copy'])
    fireEvent.click(running.container.querySelector('.kbp-trow__title')!)
    expect(running.taskActions.open).toHaveBeenCalledOnce()
    expect(running.taskActions.cancel).not.toHaveBeenCalled()

    cleanup()
    const queued = await show(request('queued', { sessionId: null }), 2)
    expect(
      [...queued.container.querySelectorAll('.kbp-q2a')].map((button) => button.textContent),
    ).toEqual(['Details', 'Move to front'])
    fireEvent.click(queued.container.querySelector('.kbp-trow__title')!)
    expect(queued.onOpen).toHaveBeenCalledOnce()
    expect(queued.taskActions.cancel).not.toHaveBeenCalled()

    cleanup()
    const firstQueued = await show(request('queued', { sessionId: null }), 1)
    expect(
      [...firstQueued.container.querySelectorAll('.kbp-q2a')].map((button) => button.textContent),
    ).toEqual(['Details'])
  })
})
