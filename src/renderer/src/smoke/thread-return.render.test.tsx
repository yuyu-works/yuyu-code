import { act, cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { threadFromSnapshot, type AgentId, type SessionSnapshot } from '@shared/thread'
import { SessionView } from '@renderer/features/session/session-view'
import { applyLanguage } from '@renderer/lib/i18n'
import { learnSessionHosts } from '@renderer/lib/host'
import { leaveThread } from '@renderer/features/session/reading-position'
import { forgetSession, rewatchAll, useThreadsStore, type Replica } from '@renderer/stores/threads'
import { mountGuard, seedStores, settle } from './fixtures'

const SESSION = 'running'
let refreshes: {
  method: string
  answer(result: unknown): void
  fail(error: unknown): void
}[] = []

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
    guard.expectNoCrash('Returning session after reconnect')
  })
})
