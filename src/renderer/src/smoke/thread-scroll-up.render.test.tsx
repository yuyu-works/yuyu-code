import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  prependEntries,
  threadFromSnapshot,
  type AgentId,
  type SessionSnapshot,
  type ThreadEntry,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { Thread } from '@renderer/features/session/thread'
import { attachScaleHold, leaveThread } from '@renderer/features/session/reading-position'
import { useOutline, type OutlineRow } from '@renderer/features/session/outline/use-outline'
import {
  beginOutlineFetch,
  commitCachedOutline,
} from '@renderer/features/session/outline/outline-cache'
import { applyLanguage } from '@renderer/lib/i18n'
import { learnSessionHosts } from '@renderer/lib/host'
import { forgetSession, loadOlder, useThreadsStore, type Replica } from '@renderer/stores/threads'
import { mountGuard, seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

const SESSION = 'scroll-up-test'

let pendingRequests: {
  method: string
  params?: unknown
  answer(result: unknown): void
  fail(error: unknown): void
}[] = []

function makeTurnEntries(turn: number): ThreadEntry[] {
  return [
    {
      kind: 'user',
      id: `u-${turn}`,
      content: [{ type: 'text', text: `Question ${turn}` }],
      at: turn * 10,
    },
    {
      kind: 'agent',
      id: `a-${turn}`,
      markdown: `Answer for turn ${turn}.\n\n${'Paragraph detail line. '.repeat(8)}`,
      attachments: [],
      streaming: false,
      at: turn * 10 + 1,
    },
    {
      kind: 'turn_end',
      id: `e-${turn}`,
      stopReason: 'end_turn',
      durationMs: 100,
    },
  ]
}

function makeSnapshot(fromTurn: number, count: number, older: number | null): SessionSnapshot {
  const entries: ThreadEntry[] = []
  for (let t = fromTurn; t < fromTurn + count; t++) entries.push(...makeTurnEntries(t))
  return {
    session: {
      id: SESSION,
      agentId: 'claude-code' as AgentId,
      projectPath: '/repo',
      acpSessionId: null,
      status: 'ready',
      title: 'Scroll up test',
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
    entries,
    seq: 1,
    older,
    plan: null,
  }
}

function installScrollSteadyMock(viewport: HTMLElement, content: HTMLElement): () => void {
  let prevCount = content.querySelectorAll('[data-message-id]').length
  const observer = new MutationObserver(() => {
    const nextCount = content.querySelectorAll('[data-message-id]').length
    if (nextCount > prevCount) {
      viewport.scrollTop += (nextCount - prevCount) * 180
      prevCount = nextCount
    }
  })
  observer.observe(content, { childList: true })
  return () => observer.disconnect()
}

function seedThread(fromTurn: number, count: number, older: number | null): void {
  const page = makeSnapshot(fromTurn, count, older)
  const state = threadFromSnapshot(page)
  learnSessionHosts('studio', [SESSION])
  const replica: Replica = {
    state,
    seq: 1,
    status: 'ready',
    error: null,
    older,
    loadingOlder: false,
    olderFailure: null,
    gap: null,
    plan: null,
    writingStalled: false,
  }
  useThreadsStore.setState((current) => ({
    replicas: { ...current.replicas, [SESSION]: replica },
  }))
}

beforeEach(() => {
  applyLanguage('en')
  pendingRequests = []
  seedStores()
  leaveThread(SESSION, null)
  const request = (method: string, params?: unknown) => {
    if (method === 'sessions.watch' || method === 'sessions.show') return Promise.resolve(undefined)
    if (method === 'sessions.outline') return Promise.resolve({ entries: [] })
    return new Promise((answer, fail) => pendingRequests.push({ method, params, answer, fail }))
  }
  window.kettu.agents = new Proxy({} as typeof window.kettu.agents, {
    get: (_target, key) => (key === 'request' ? request : () => () => {}),
  })
  window.kettu.hosts = new Proxy({} as typeof window.kettu.hosts, {
    get: (_target, key) =>
      key === 'request'
        ? (_hostId: string, method: string, params: unknown) => request(method, params)
        : () => () => {},
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  forgetSession(SESSION)
  leaveThread(SESSION, null)
  pendingRequests = []
})

describe('thread scroll-up performance behaviors', () => {
  it('debounces scale-hold reads and skips spotBox layout reads while user is actively scrolling', () => {
    vi.useFakeTimers()
    const viewport = document.createElement('div')
    const content = document.createElement('div')
    const item = document.createElement('div')
    item.dataset.messageId = 'a-1'
    const p = document.createElement('p')
    p.textContent = 'Line one of a long message'
    item.appendChild(p)
    content.appendChild(item)
    viewport.appendChild(content)
    document.body.appendChild(viewport)

    let scrollTop = 300
    let rectCalls = 0
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 400 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v
      },
    })
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 400, left: 0, right: 800, width: 800, height: 400 }) as DOMRect
    content.getBoundingClientRect = () =>
      ({
        top: -scrollTop,
        bottom: 2000 - scrollTop,
        left: 0,
        right: 700,
        width: 700,
        height: 2000,
      }) as DOMRect
    item.getBoundingClientRect = () => {
      rectCalls += 1
      return {
        top: -scrollTop,
        bottom: 200 - scrollTop,
        left: 0,
        right: 700,
        width: 700,
        height: 200,
      } as DOMRect
    }
    p.getBoundingClientRect = () => {
      rectCalls += 1
      return {
        top: -scrollTop,
        bottom: 200 - scrollTop,
        left: 0,
        right: 700,
        width: 700,
        height: 200,
      } as DOMRect
    }

    const hold = attachScaleHold({
      viewport,
      content,
      following: () => false,
      toEnd: () => {},
    })
    // Initial settled read populates `spot`.
    vi.advanceTimersByTime(150)
    const afterInitial = rectCalls
    expect(afterInitial).toBeGreaterThan(0)

    // Continuous wheel + scroll every 40 ms for 280 ms (7 events): must NOT trigger spotBox or
    // intermediate topSpot reads until scrolling settles.
    for (let i = 0; i < 7; i++) {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }))
      scrollTop = Math.max(0, scrollTop - 30)
      hold.scrolled()
      vi.advanceTimersByTime(40)
    }
    expect(rectCalls).toBe(afterInitial)

    // Once scrolling settles past SPOT_READ_MS, a single debounced read refreshes the anchor.
    vi.advanceTimersByTime(150)
    expect(rectCalls).toBeGreaterThan(afterInitial)

    hold.dispose()
    viewport.remove()
  })

  it('preserves outline rows array reference when prepending older entries already listed by the host', async () => {
    seedThread(10, 5, 30)
    const ticket = beginOutlineFetch(SESSION)
    commitCachedOutline(
      SESSION,
      Array.from({ length: 15 }, (_, i) => ({
        entryId: `u-${i}`,
        pos: i * 3,
        text: `Question ${i}`,
        title: `Turn ${i}`,
        body: `Question ${i}`,
        at: i * 10,
      })),
      ticket,
    )

    const seen: OutlineRow[][] = []
    function Probe() {
      const { rows } = useOutline(SESSION)
      useEffect(() => {
        seen.push(rows)
      }, [rows])
      return null
    }

    render(<Probe />)
    await settle()
    expect(seen).toHaveLength(1)
    const beforeRows = seen[0]!
    expect(beforeRows).toHaveLength(15)

    // Prepend turns 5..9 (all already present in `listed`, and `older` is still > 0).
    const olderEntries: ThreadEntry[] = []
    for (let t = 5; t < 10; t++) olderEntries.push(...makeTurnEntries(t))
    act(() => {
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState((current) => ({
        replicas: {
          ...current.replicas,
          [SESSION]: {
            ...replica,
            state: prependEntries(replica.state!, olderEntries),
            older: 15,
          },
        },
      }))
    })
    await settle()

    expect(seen).toHaveLength(1)
    expect(seen[0]).toBe(beforeRows)
  })

  it('silently prefetches the older page while local items remain without toggling loadingOlder, and upgrades on reaching top', async () => {
    // 12 turns = 36 items; initial shownFrom leaves ~18-24 unrendered items so scrolling up crosses
    // PREFETCH_ITEMS while local items still remain.
    seedThread(40, 25, 120)
    const guard = mountGuard()
    render(
      <TooltipProvider>
        <Thread
          sessionId={SESSION}
          projectPath="/repo"
          agentName="Agent"
          working={false}
          commenting={false}
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2400 })
    viewport.scrollTop = 1800
    await settle()
    // Move one rAF step at a time (in happy-dom prepended items have 0 layout height, so reset
    // scrollTop away from the edge right after each rAF tick just like ScrollSteady does in a browser).
    const content = viewport.querySelector<HTMLElement>('[data-slot="message-scroller-content"]')!
    const stopSteady = installScrollSteadyMock(viewport, content)
    expect(pendingRequests.filter((r) => r.method === 'sessions.page')).toHaveLength(0)
    for (let step = 0; step < 15; step++) {
      viewport.scrollTop = 100
      fireEvent.wheel(viewport, { deltaY: -400 })
      fireEvent.scroll(viewport)
      await settle()
      if (pendingRequests.some((r) => r.method === 'sessions.page')) break
    }
    stopSteady()
    // Local items must still remain unrendered when the silent prefetch fires.
    expect(content.querySelectorAll('[data-message-id]').length).toBeLessThan(75)

    const pageReqs = pendingRequests.filter((r) => r.method === 'sessions.page')
    expect(pageReqs).toHaveLength(1)
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)

    // Calling non-silent loadOlder while the silent prefetch is still in flight reuses the single
    // request (no second RPC) and surfaces loadingOlder = true.
    const upgraded = loadOlder(SESSION)
    expect(upgraded).toBeDefined()
    expect(pendingRequests.filter((r) => r.method === 'sessions.page')).toHaveLength(1)
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(true)

    const pageEntries: ThreadEntry[] = []
    for (let t = 10; t < 20; t++) pageEntries.push(...makeTurnEntries(t))
    await act(async () => {
      pageReqs[0]!.answer({ entries: pageEntries, older: 30 })
      await upgraded
    })
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)
    expect(useThreadsStore.getState().replicas[SESSION]?.older).toBe(30)
  })

  it('backs off silently when a silent prefetch fails and still shows olderFailure on explicit load', async () => {
    seedThread(20, 10, 60)
    const first = loadOlder(SESSION, false, { silent: true })
    expect(first).toBeDefined()
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)
    expect(pendingRequests.filter((r) => r.method === 'sessions.page')).toHaveLength(1)

    await act(async () => {
      pendingRequests[0]!.fail(new Error('offline'))
      expect(await first).toBe(false)
    })
    // Silent failure must not surface an error banner early, and immediate silent retry is gated.
    expect(useThreadsStore.getState().replicas[SESSION]?.olderFailure).toBeNull()
    expect(loadOlder(SESSION, false, { silent: true })).toBeUndefined()

    // Explicit non-silent load when reaching the top still runs and surfaces olderFailure if it fails.
    const explicit = loadOlder(SESSION)
    expect(explicit).toBeDefined()
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(true)
    const reqs = pendingRequests.filter((r) => r.method === 'sessions.page')
    expect(reqs).toHaveLength(2)
    await act(async () => {
      reqs[1]!.fail(new Error('still offline'))
      expect(await explicit).toBe(false)
    })
    expect(useThreadsStore.getState().replicas[SESSION]?.olderFailure?.message).toContain(
      'still offline',
    )
  })

  it('does not fire silent prefetch while a turn is actively working', async () => {
    seedThread(40, 25, 120)
    const guard = mountGuard()
    render(
      <TooltipProvider>
        <Thread
          sessionId={SESSION}
          projectPath="/repo"
          agentName="Agent"
          working={true}
          commenting={false}
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2400 })
    viewport.scrollTop = 1800
    await settle()
    // Step down into the prefetch band while local items still remain; working=true suppresses silent prefetch.
    const content = viewport.querySelector<HTMLElement>('[data-slot="message-scroller-content"]')!
    const stopSteady = installScrollSteadyMock(viewport, content)
    expect(pendingRequests.filter((r) => r.method === 'sessions.page')).toHaveLength(0)
    // Scroll into the prefetch band (with >= 4 local items still unrendered): working=true must not prefetch.
    while (content.querySelectorAll('[data-message-id]').length < 68) {
      viewport.scrollTop = 100
      fireEvent.wheel(viewport, { deltaY: -400 })
      fireEvent.scroll(viewport)
      await settle()
    }
    stopSteady()
    expect(pendingRequests.filter((r) => r.method === 'sessions.page')).toHaveLength(0)
  })

  it('flushes a ready silent page without latching loadingOlder and still allows the next page load', async () => {
    vi.useFakeTimers()
    seedThread(30, 10, 90)
    const prefetched = loadOlder(SESSION, false, { silent: true })
    expect(prefetched).toBeDefined()
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)
    const reqs = () => pendingRequests.filter((r) => r.method === 'sessions.page')
    expect(reqs()).toHaveLength(1)

    const page1: ThreadEntry[] = []
    for (let t = 20; t < 30; t++) page1.push(...makeTurnEntries(t))
    reqs()[0]!.answer({ entries: page1, older: 60 })
    // Drain only microtasks; do not advance the 450 ms fallback timer.
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(useThreadsStore.getState().replicas[SESSION]?.older).toBe(90)
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)

    // Reaching the top promotes the already-arrived silent page without issuing a second request
    // or latching loadingOlder to true.
    const promoted = loadOlder(SESSION)
    expect(promoted).toBeDefined()
    expect(useThreadsStore.getState().replicas[SESSION]?.older).toBe(60)
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)
    expect(reqs()).toHaveLength(1)

    await act(async () => {
      expect(await promoted).toBe(true)
    })

    // A subsequent loadOlder immediately issues the next page request.
    const second = loadOlder(SESSION)
    expect(second).toBeDefined()
    expect(reqs()).toHaveLength(2)
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(true)

    const page2: ThreadEntry[] = []
    for (let t = 10; t < 20; t++) page2.push(...makeTurnEntries(t))
    await act(async () => {
      reqs()[1]!.answer({ entries: page2, older: 30 })
      expect(await second).toBe(true)
    })
    expect(useThreadsStore.getState().replicas[SESSION]?.older).toBe(30)
    expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)
  })

  it('keeps scrolling to older pages in Thread when a ready silent prefetch is promoted at the top', async () => {
    seedThread(40, 25, 120)
    const guard = mountGuard()
    try {
      render(
        <TooltipProvider>
          <Thread
            sessionId={SESSION}
            projectPath="/repo"
            agentName="Agent"
            working={false}
            commenting={false}
          />
        </TooltipProvider>,
        guard.rootOptions,
      )
      const viewport = document.querySelector<HTMLElement>(
        '[data-kettu-region="thread"] [aria-label]',
      )!
      Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 })
      Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2400 })
      viewport.scrollTop = 1800
      await settle()
      const content = viewport.querySelector<HTMLElement>('[data-slot="message-scroller-content"]')!
      const stopSteady = installScrollSteadyMock(viewport, content)
      const pageReqs = () => pendingRequests.filter((r) => r.method === 'sessions.page')

      // Scroll up until the silent prefetch fires and all currently loaded items reach shownFrom=0,
      // while the prefetched page has not yet arrived.
      for (let step = 0; step < 30; step++) {
        if (pageReqs().length === 1 && content.querySelectorAll('[data-message-id]').length >= 75) {
          break
        }
        viewport.scrollTop = 100
        fireEvent.wheel(viewport, { deltaY: -400 })
        fireEvent.scroll(viewport)
        await settle()
      }
      expect(pageReqs()).toHaveLength(1)
      expect(content.querySelectorAll('[data-message-id]').length).toBe(75)
      expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)

      // Move slightly below the top threshold, freeze timers so the 450 ms fallback cannot fire,
      // and deliver the silent page into the ready queue.
      viewport.scrollTop = 900
      vi.useFakeTimers()
      const page1: ThreadEntry[] = []
      for (let t = 36; t < 40; t++) page1.push(...makeTurnEntries(t))
      pageReqs()[0]!.answer({ entries: page1, older: 108 })
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(useThreadsStore.getState().replicas[SESSION]?.older).toBe(120)
      expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)

      // User scrolls to the top before 450 ms elapses: Thread promotes and merges page 1 without
      // latching loadingOlder=true or issuing a duplicate request.
      viewport.scrollTop = 0
      fireEvent.wheel(viewport, { deltaY: -400 })
      fireEvent.scroll(viewport)
      await act(async () => {
        vi.advanceTimersByTime(20)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(useThreadsStore.getState().replicas[SESSION]?.older).toBe(108)
      expect(useThreadsStore.getState().replicas[SESSION]?.loadingOlder).toBe(false)
      expect(pageReqs()).toHaveLength(1)

      // Continue scrolling up through the merged page in Thread: it must fetch the next older page.
      for (let step = 0; step < 15; step++) {
        if (pageReqs().length >= 2) break
        viewport.scrollTop = 0
        fireEvent.wheel(viewport, { deltaY: -400 })
        fireEvent.scroll(viewport)
        await act(async () => {
          vi.advanceTimersByTime(20)
          await Promise.resolve()
          await Promise.resolve()
        })
      }
      stopSteady()
      expect(pageReqs()).toHaveLength(2)
      expect(pageReqs()[1]!.params).toMatchObject({ sessionId: SESSION, before: 108 })
      guard.expectNoCrash('scroll-up ready silent promote')
    } finally {
      guard.restore()
    }
  })

  it('stays at the new scroll position when text scale changes mid-scroll before settle', () => {
    vi.useFakeTimers()
    const OriginalResizeObserver = globalThis.ResizeObserver
    const prevTextSize = document.documentElement.dataset.textSize
    const resizeRef: { run: (() => void) | null } = { run: null }
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        resizeRef.run = () => cb([], this as unknown as ResizeObserver)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver

    const viewport = document.createElement('div')
    const content = document.createElement('div')
    let scrollTop = 5000
    const makeRow = (id: string, topInContent: number) => {
      const row = document.createElement('div')
      row.dataset.messageId = id
      const p = document.createElement('p')
      p.textContent = `Message ${id}`
      row.appendChild(p)
      const rect = () =>
        ({
          top: topInContent - scrollTop,
          bottom: topInContent + 200 - scrollTop,
          left: 0,
          right: 700,
          width: 700,
          height: 200,
        }) as DOMRect
      row.getBoundingClientRect = rect
      p.getBoundingClientRect = rect
      content.appendChild(row)
    }
    makeRow('m-2000', 2000)
    makeRow('m-5000', 5000)
    viewport.appendChild(content)
    document.body.appendChild(viewport)

    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10000 })
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v
      },
    })
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600 }) as DOMRect
    content.getBoundingClientRect = () =>
      ({
        top: -scrollTop,
        bottom: 10000 - scrollTop,
        left: 0,
        right: 700,
        width: 700,
        height: 10000,
      }) as DOMRect

    const hold = attachScaleHold({
      viewport,
      content,
      following: () => false,
      toEnd: () => {},
    })
    try {
      // Settle at 5000 so scale hold captures m-5000.
      vi.advanceTimersByTime(150)

      // Scroll from 5000 to 2000 and change text scale before the 100 ms read settles.
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true }))
      scrollTop = 2000
      hold.scrolled()
      vi.advanceTimersByTime(40)

      document.documentElement.dataset.textSize = 'large'
      resizeRef.run?.()
      expect(viewport.scrollTop).toBe(2000)
    } finally {
      hold.dispose()
      viewport.remove()
      globalThis.ResizeObserver = OriginalResizeObserver
      if (prevTextSize === undefined) delete document.documentElement.dataset.textSize
      else document.documentElement.dataset.textSize = prevTextSize
    }
  })
})
