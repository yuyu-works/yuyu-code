import { act, cleanup, render, screen, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentId, SessionSnapshot, SessionStatus } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { SessionView } from '@renderer/features/session/session-view'
import { applyLanguage } from '@renderer/lib/i18n'
import { forgetSession, rewatchAll, useThreadsStore, type Replica } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'running'

// happy-dom tells of a selection change at once, in the middle of the editor's own update, where a
// browser waits for it to end; first on the document, this keeps the editor from hearing it.
document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation())

// happy-dom rejects a promise nobody waits for when an animation is cancelled.
MotionGlobalConfig.skipAnimations = true

function snapshot(seq: number, status: SessionStatus, messages: string[]): SessionSnapshot {
  return {
    session: {
      id: SESSION,
      agentId: 'claude-code' as AgentId,
      projectPath: '/Users/me/code/app',
      acpSessionId: null,
      status,
      title: 'Session running',
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: null,
      turnStartUsed: null,
      createdAt: 1,
      updatedAt: seq,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
      suggestion: null,
    },
    entries: messages.map((text, at) => ({
      kind: 'user',
      id: `u${at}`,
      content: [{ type: 'text', text }],
      at,
    })),
    seq,
    older: null,
    plan: null,
  }
}

/** The page's requests to read the thread again, which each test answers. */
let refreshes: { answer(snapshot: SessionSnapshot): void; fail(error: unknown): void }[] = []

function request(method: string): Promise<unknown> {
  if (method === 'sessions.watch') return Promise.resolve(undefined)
  if (method === 'sessions.open') return Promise.resolve(snapshot(1, 'running', ['First']))
  return new Promise((answer, fail) => {
    if (method === 'sessions.snapshot') refreshes.push({ answer, fail })
  })
}

beforeEach(() => {
  refreshes = []
  const api = window.kettu as unknown as Record<string, unknown>
  api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, key) => (key === 'request' ? request : () => () => {}),
  })
  seedStores()
})

afterEach(() => {
  cleanup()
  forgetSession(SESSION)
})

describe.each([
  { locale: 'en', title: 'This may be out of date', busy: 'Refreshing…', retry: 'Retry' },
  { locale: 'zh-CN', title: '内容可能不是最新的', busy: '正在刷新…', retry: '重试' },
] as const)('a thread that could not be refreshed ($locale)', ({ locale, title, busy, retry }) => {
  it('stays and says it may be out of date, until Retry brings the latest state (#1104)', async () => {
    applyLanguage(locale)
    render(
      <TooltipProvider>
        <SessionView sessionId={SESSION} />
      </TooltipProvider>,
    )
    await settle()
    const notice = () => document.querySelector<HTMLElement>('[data-state="stale"]')
    expect(screen.queryByText('First')).not.toBeNull()
    expect(notice()).toBeNull()

    // The connection to the host is back, and the thread does not come through in time.
    act(() => rewatchAll())
    await settle()
    const timeout = { name: 'PortRequestError', code: 'timeout', message: 'No answer in 30 s' }
    await act(async () => refreshes.at(-1)!.fail(timeout))
    expect(notice()?.textContent).toContain(title)
    expect(screen.queryByText('First')).not.toBeNull()

    act(() => within(notice()!).getByRole('button', { name: retry }).click())
    expect(notice()?.textContent).toContain(busy)
    expect(refreshes).toHaveLength(2)
    await act(async () => refreshes.at(-1)!.answer(snapshot(9, 'ready', ['First', 'Second'])))
    await settle()
    expect(notice()).toBeNull()
    expect(screen.queryByText('Second')).not.toBeNull()
  })

  it('says nothing of what this computer kept until the host fails to answer', async () => {
    applyLanguage(locale)
    render(
      <TooltipProvider>
        <SessionView sessionId={SESSION} />
      </TooltipProvider>,
    )
    await settle()
    const notice = () => document.querySelector<HTMLElement>('[data-state="stale"]')
    const show = (change: Partial<Replica>): void =>
      act(() =>
        useThreadsStore.setState(({ replicas }) => ({
          replicas: { [SESSION]: { ...replicas[SESSION]!, ...change } },
        })),
      )
    show({ kept: true, status: 'loading' })
    expect(screen.queryByText('First')).not.toBeNull()
    expect(notice()).toBeNull()
    show({ status: 'error', error: 'offline' })
    expect(screen.queryByText('First')).not.toBeNull()
    expect(notice()?.textContent).toContain(title)
  })
})
