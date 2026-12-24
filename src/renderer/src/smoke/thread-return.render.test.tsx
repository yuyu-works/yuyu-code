import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { threadFromSnapshot, type AgentId, type SessionSnapshot } from '@shared/thread'
import { Toaster } from '@renderer/components/ui/toast'
import * as messageScroller from '@renderer/components/ui/message-scroller'
import { SessionView } from '@renderer/features/session/session-view'
import { applyLanguage } from '@renderer/lib/i18n'
import { learnSessionHosts } from '@renderer/lib/host'
import { leaveThread } from '@renderer/features/session/reading-position'
import { forgetSession, rewatchAll, useThreadsStore, type Replica } from '@renderer/stores/threads'
import { useSessionsStore } from '@renderer/stores/sessions'
import { mountGuard, seedStores, settle } from './fixtures'

const SESSION = 'running'
const threadRenderProbe = { count: 0 }
const originalMessageScrollerContent = messageScroller.MessageScrollerContent

let refreshes: {
  method: string
  answer(result: unknown): void
  fail(error: unknown): void
}[] = []
let restoreMessageScrollerSpy = (): void => {}

MotionGlobalConfig.skipAnimations = true

function snapshot(): SessionSnapshot {
  return {
    session: {
      id: SESSION,
      agentId: 'claude-code' as AgentId,
      projectPath: '/Users/me/code/app',
      acpSessionId: null,
      status: 'ready',
      title: 'Long session',
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: null,
      turnStartUsed: null,
      createdAt: 1,
      updatedAt: 5,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
      suggestion: null,
    },
    entries: Array.from({ length: 20 }, (_, index) => ({
      kind: 'user' as const,
      id: `tail-${index}`,
      content: [{ type: 'text' as const, text: `Saved tail ${index}` }],
      at: index,
    })),
    seq: 5,
    older: 500,
    plan: null,
  }
}

beforeEach(() => {
  applyLanguage('en')
  refreshes = []
  threadRenderProbe.count = 0
  const spy = vi.spyOn(messageScroller, 'MessageScrollerContent').mockImplementation((props) => {
    threadRenderProbe.count += 1
    return originalMessageScrollerContent(props)
  })
  restoreMessageScrollerSpy = () => spy.mockRestore()
  seedStores()
  const page = snapshot()
  const state = threadFromSnapshot(page)
  learnSessionHosts('studio', [SESSION])
  const replica: Replica = {
    state,
    seq: 0,
    status: 'loading',
    error: null,
    older: 500,
    loadingOlder: false,
    olderFailure: null,
    gap: null,
    plan: null,
    writingStalled: false,
    kept: true,
  }
  useThreadsStore.setState((current) => ({
    replicas: { ...current.replicas, [SESSION]: replica },
  }))
  leaveThread(SESSION, {
    item: 'older-target',
    entry: 'older-target',
    offset: 18,
    from: 'older-start',
    older: 100,
  })
  const request = (method: string) => {
    if (method === 'sessions.watch') return Promise.resolve(undefined)
    return new Promise((answer, fail) => refreshes.push({ method, answer, fail }))
  }
  window.kettu.agents = new Proxy({} as typeof window.kettu.agents, {
    get: (_target, key) => (key === 'request' ? request : () => () => {}),
  })
  window.kettu.hosts = new Proxy({} as typeof window.kettu.hosts, {
    get: (_target, key) =>
      key === 'request' ? (_hostId: string, method: string) => request(method) : () => () => {},
  })
})

afterEach(() => {
  cleanup()
  restoreMessageScrollerSpy()
  restoreMessageScrollerSpy = () => {}
  forgetSession(SESSION)
  refreshes = []
})

describe('returning to a reading position from a kept page', () => {
  it('shows the kept tail while the host snapshot is still pending', async () => {
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()

    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )
    expect(viewport).not.toBeNull()
    expect(viewport!.classList.contains('invisible')).toBe(false)
    expect(document.body.textContent).toContain('Saved tail 19')
    guard.expectNoCrash('Returning session')
  })

  it('does not offer to resume a turn from the kept session summary', async () => {
    const summary = useSessionsStore.getState().byId[SESSION]!
    useSessionsStore.getState().upsert({
      ...summary,
      status: 'ready',
      interrupted: { at: 1, reason: 'restart' },
    })

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()

    expect(document.querySelector('[data-interrupted-continue]')).toBeNull()
    guard.expectNoCrash('Kept session interrupted state')
  })

  it('restores the saved position after an offline refresh and return', async () => {
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const firstRead = refreshes.find((request) => request.method.startsWith('sessions.'))
    expect(firstRead).toBeDefined()
    await act(async () => {
      firstRead!.fail(Object.assign(new Error('offline'), { code: 'host_offline' }))
      await settle()
    })
    expect(document.body.textContent).toContain('Saved tail 19')

    act(() => rewatchAll())
    await settle()
    const reconnect = refreshes.findLast((request) => request.method === 'sessions.snapshot')!
    await act(async () => {
      reconnect.answer(snapshot())
      await settle()
    })
    const page = refreshes.findLast((request) => request.method === 'sessions.pageWindow')
    expect(page).toBeDefined()
    await act(async () => {
      page!.answer({
        entries: [
          {
            kind: 'user',
            id: 'older-target',
            content: [{ type: 'text', text: 'Restored target' }],
            at: 0,
          },
        ],
        older: 90,
        newer: null,
      })
      await settle()
    })
    expect(document.querySelector('[data-return-item]')).not.toBeNull()
    expect(document.body.textContent).toContain('Restored target')
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const restoredTop = viewport.scrollTop
    const threads = await import('@renderer/stores/threads')
    await act(async () => {
      threads.receiveBatch({
        sessionId: SESSION,
        seq: 6,
        patches: [
          {
            op: 'entry.add',
            entry: {
              kind: 'agent',
              id: 'new-output',
              markdown: 'New output after returning',
              attachments: [],
              streaming: true,
            },
          },
        ],
      })
      await settle()
    })
    expect(viewport.scrollTop).toBe(restoredTop)
    guard.expectNoCrash('Returning session after reconnect')
  })

  it('keeps the kept page visible and respects a reader scroll before the older page arrives', async () => {
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const firstRead = refreshes.find((request) => request.method.startsWith('sessions.'))!
    await act(async () => {
      firstRead.fail(Object.assign(new Error('offline'), { code: 'host_offline' }))
      await settle()
    })

    act(() => rewatchAll())
    await settle()
    const reconnect = refreshes.findLast((request) => request.method === 'sessions.snapshot')!
    await act(async () => {
      reconnect.answer(snapshot())
      await settle()
    })
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    viewport.scrollTop = 42
    fireEvent.wheel(viewport, { deltaY: 120 })
    expect(viewport.classList.contains('invisible')).toBe(false)
    expect(document.body.textContent).toContain('Saved tail 19')

    const page = refreshes.findLast((request) => request.method === 'sessions.pageWindow')!
    await act(async () => {
      page.answer({
        entries: [
          {
            kind: 'user',
            id: 'older-target',
            content: [{ type: 'text', text: 'Restored target' }],
            at: 0,
          },
        ],
        older: 90,
        newer: null,
      })
      await settle()
    })
    expect(useThreadsStore.getState().replicas[SESSION]?.state?.byId['older-target']).toBeDefined()
    expect(document.querySelector('[data-return-item]')).toBeNull()
    expect(viewport.scrollTop).toBe(42)
    guard.expectNoCrash('Reader scroll before returning')
  })

  it('does not retry a failed return or toast again while output streams', async () => {
    const guard = mountGuard()
    const page = snapshot()
    page.entries = [
      ...page.entries.slice(0, -1),
      {
        kind: 'agent',
        id: 'tail-19',
        markdown: 'reply',
        attachments: [],
        streaming: true,
      },
    ]
    const before = [...document.querySelectorAll('[data-toast-id]')].length
    render(
      <>
        <Toaster />
        <SessionView sessionId={SESSION} />
      </>,
      guard.rootOptions,
    )
    await settle()
    const open = refreshes.findLast((request) => request.method === 'sessions.open')!
    await act(async () => {
      open.answer(page)
      await settle()
    })
    const pageRead = refreshes.findLast((request) => request.method === 'sessions.pageWindow')!
    await act(async () => {
      pageRead.fail(new Error('history unavailable'))
      await settle()
    })
    const requests = () =>
      refreshes.filter((request) => request.method === 'sessions.pageWindow').length
    const toasts = () => document.querySelectorAll('[data-toast-id]').length - before
    expect(requests()).toBe(1)
    expect(toasts()).toBe(1)

    const threads = await import('@renderer/stores/threads')
    const baselineRenders = threadRenderProbe.count
    await act(async () => {
      threads.receiveBatch({
        sessionId: SESSION,
        seq: 6,
        patches: [{ op: 'entry.appendText', id: 'tail-19', text: ' more' }],
      })
      await settle()
    })
    expect(threadRenderProbe.count).toBe(baselineRenders)
    expect(requests()).toBe(1)
    expect(toasts()).toBe(1)
    guard.expectNoCrash('Streaming after a failed return')
  })
})
