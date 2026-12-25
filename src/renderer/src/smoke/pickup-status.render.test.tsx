import { act, cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { newSession } from '@renderer/app/actions'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { NewSessionView } from '@renderer/features/session/new-session'
import { focusedPane } from '@renderer/features/split/layout'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { resetLayout, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

function makeSession(id: string, now: number, overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id,
    agentId: 'claude-code' as AgentId,
    projectPath: '/Users/me/code/app',
    scratch: false,
    title: id,
    status: 'closed',
    attention: 'none',
    permissionCount: 0,
    createdAt: now - 3_600_000,
    updatedAt: now - 120_000,
    parentId: null,
    origin: 'user',
    routine: null,
    description: null,
    missing: false,
    branch: 'main',
    pr: null,
    cache: null,
    model: null,
    pinnedAt: null,
    archivedAt: null,
    acpSessionId: null,
    ...overrides,
  }
}

beforeEach(() => {
  const now = Date.now()
  seedStores()
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      general: { ...s.settings.general, newSessionList: 'sessions' },
    },
  }))
  useSessionsStore.getState().setAll([
    makeSession('crashed', now, {
      title: 'Crashed work',
      status: 'closed',
      lastTurn: null,
      interrupted: { at: now - 180_000, reason: 'crash' },
      updatedAt: now - 180_000,
    }),
    makeSession('failed', now, {
      title: 'Failed work',
      status: 'closed',
      attention: 'error',
      lastTurn: { reason: 'failed', endedAt: now - 300_000 },
      updatedAt: now - 300_000,
    }),
    makeSession('done', now, {
      title: 'Done work',
      status: 'ready',
      lastTurn: { reason: 'end_turn', endedAt: now - 420_000 },
      updatedAt: now - 420_000,
    }),
  ])
  act(() => {
    resetLayout(null, null)
    newSession(null, true, null)
  })
})

afterEach(() => {
  cleanup()
  applyLanguage('en')
})

function renderNewSession() {
  const paneId = focusedPane(useViewStore.getState().layout).id
  return render(
    <TooltipProvider>
      <NewSessionView paneId={paneId} project={null} noProject />
    </TooltipProvider>,
  )
}

describe('NewSessionView pickup status copy', () => {
  it('renders Interrupted and Failed with relative time and no dots in English and Chinese', async () => {
    applyLanguage('en')
    const view = renderNewSession()
    await settle()

    const statusOf = (title: string) => {
      const rows = [...view.container.querySelectorAll('.kettu-pickup__row')]
      const row = rows.find((el) => el.textContent?.includes(title))
      return row?.querySelector('.kettu-pickup__status') ?? null
    }

    const crashedStatus = statusOf('Crashed work')
    expect(crashedStatus?.getAttribute('data-status')).toBe('interrupted')
    expect(crashedStatus?.textContent).toBe('Interrupted 3 min ago')
    expect(crashedStatus?.querySelector('.kettu-pickup__dot')).toBeNull()

    const failedStatus = statusOf('Failed work')
    expect(failedStatus?.getAttribute('data-status')).toBe('failed')
    expect(failedStatus?.textContent).toBe('Failed 5 min ago')
    expect(failedStatus?.querySelector('.kettu-pickup__dot')).toBeNull()

    const doneStatus = statusOf('Done work')
    expect(doneStatus?.textContent).toBe('Finished 7 min ago')

    act(() => {
      applyLanguage('zh-CN')
    })
    await settle()

    expect(statusOf('Crashed work')?.textContent).toBe('3 分钟前中断')
    expect(statusOf('Failed work')?.textContent).toBe('5 分钟前失败')
    expect(statusOf('Done work')?.textContent).toBe('7 分钟前完成')
  })
})
