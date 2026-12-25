import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  threadFromSnapshot,
  type AgentId,
  type ConfigOption,
  type SessionSnapshot,
  type ThreadEntry,
} from '@shared/thread'
import { Toaster } from '@renderer/components/ui/toast'
import { toast as affectToast } from '@renderer/components/affect/toaster'
import { DropdownMenu, DropdownMenuContent } from '@renderer/components/ui/dropdown-menu'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import * as messageScroller from '@renderer/components/ui/message-scroller'
import { SessionView } from '@renderer/features/session/session-view'
import { Thread } from '@renderer/features/session/thread'
import SideChatPane from '@renderer/features/side-chat/side-chat-rail'
import { PreviewFloatingChat } from '@renderer/features/files/preview-floating-chat'
import { Composer } from '@renderer/features/session/composer/composer'
import { ChangesCard } from '@renderer/features/session/entries/changes-card'
import { NoticeEntry } from '@renderer/features/session/entries/basic'
import { ReplyFooter, UserActions } from '@renderer/features/session/entries/message-actions'
import { MultiSessionMenuItems, SessionMenuItems } from '@renderer/features/sidebar/session-menu'
import { applyLanguage } from '@renderer/lib/i18n'
import { learnSessionHosts } from '@renderer/lib/host'
import { leaveThread } from '@renderer/features/session/reading-position'
import { setDraftDelegateTarget } from '@renderer/features/session/composer/delegation'
import { clearDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import { revealMessage, useRevealStore } from '@renderer/stores/reveal'
import { forgetSession, rewatchAll, useThreadsStore, type Replica } from '@renderer/stores/threads'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSessionsStore } from '@renderer/stores/sessions'
import { shownPage } from '@renderer/stores/session-pages'
import { setPreviewChatDraft, setPreviewChatMode } from '@renderer/stores/preview-chat'
import { askSide, steerSide, unqueueSide } from '@renderer/stores/side-chat'
import { emitAppEvent } from '@renderer/app/events'
import { mountGuard, seedStores, settle } from './fixtures'

const SESSION = 'running'
const EDITING_SESSION = 'editing'
const threadRenderProbe = { count: 0 }
const originalMessageScrollerContent = messageScroller.MessageScrollerContent

let refreshes: {
  method: string
  answer(result: unknown): void
  fail(error: unknown): void
}[] = []
let restoreMessageScrollerSpy = (): void => {}

MotionGlobalConfig.skipAnimations = true

// happy-dom reports selection changes during CodeMirror's own update, unlike a browser.
document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation())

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

async function scrollToMessageByEvents(
  viewport: HTMLElement,
  content: HTMLElement,
  messageId: string,
): Promise<HTMLElement> {
  let target = content.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`)
  for (let attempt = 0; !target && attempt < 8; attempt++) {
    viewport.scrollTop = 0
    fireEvent.wheel(viewport, { deltaY: -400 })
    fireEvent.scroll(viewport)
    await settle()
    target = content.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`)
  }
  if (!target) throw new Error(`Could not scroll to ${messageId}`)
  const index = relativeMessageIndex(messageId)
  viewport.scrollTop = index * 40
  fireEvent.wheel(viewport, { deltaY: -400 })
  fireEvent.scroll(viewport)
  await settle()
  return target
}

function relativeMessageIndex(messageId: string): number {
  const order = useThreadsStore.getState().replicas[SESSION]?.state?.order ?? []
  const numbers = order.flatMap((id) => {
    const match = /^m(\d+)$/.exec(id)
    return match ? [Number(match[1])] : []
  })
  return Number(messageId.slice(1)) - (numbers.length > 0 ? Math.min(...numbers) : 0)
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

afterEach(async () => {
  cleanup()
  affectToast.dismiss()
  await new Promise((resolve) => setTimeout(resolve, 450))
  restoreMessageScrollerSpy()
  restoreMessageScrollerSpy = () => {}
  clearDraft(SESSION)
  setDraftDelegateTarget(SESSION, null)
  useRevealStore.setState({ target: null })
  forgetSession(SESSION)
  refreshes = []
})

describe('returning to a reading position from a kept page', () => {
  it.each([
    'turn_failed',
    'agent_stopped',
    'out_of_credit',
    'protocol_conversion_failed',
    'update_resume_blocked',
    undefined,
  ] as const)('keeps the text of a saved %s notice while its actions wait', async (cause) => {
    const page = snapshot()
    const notice: ThreadEntry = {
      kind: 'notice',
      id: 'failure',
      severity: 'error',
      title: 'The previous turn failed',
      description: 'The provider could not finish the request',
      after: null,
      ...(cause ? { cause } : {}),
    }
    page.entries = [page.entries[0]!, notice]
    const install = (kept: boolean) => {
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(kept ? shownPage(page) : page),
            kept: kept || undefined,
          },
        },
      })
    }
    install(true)
    const guard = mountGuard()
    const view = render(<NoticeEntry sessionId={SESSION} entryId="failure" />, guard.rootOptions)
    await settle()
    if (cause === 'out_of_credit') {
      fireEvent.click(view.container.querySelector('button')!)
      await settle()
    }
    expect(view.container.textContent).toContain(notice.title)
    expect(view.container.textContent).toContain(notice.description)
    const enabledActions = () =>
      Array.from(view.container.querySelectorAll<HTMLButtonElement>('button'))
        .filter((button) => !button.disabled)
        .map((button) => button.textContent?.trim())
    expect(
      enabledActions().filter((label) => /retry|resume|continue|stop|dismiss/i.test(label ?? '')),
    ).toEqual([])
    if (cause === 'turn_failed') {
      expect(enabledActions()).toContain('Report a problem')
    }
    act(() => install(false))
    await settle()
    if (cause === 'turn_failed' || cause === 'protocol_conversion_failed') {
      expect(enabledActions()).toContain('Retry')
    }
    if (cause === 'protocol_conversion_failed') {
      expect(enabledActions()).toContain('Use another provider')
    }
    if (cause === 'agent_stopped' || cause === 'update_resume_blocked') {
      expect(enabledActions()).toContain('Resume')
    }
    guard.expectNoCrash('Saved error notice')
  })

  it('holds scheduled-continue cancellation until the notice is current', async () => {
    const page = snapshot()
    page.entries = [
      page.entries[0]!,
      {
        kind: 'notice',
        id: 'failure',
        severity: 'error',
        cause: 'turn_failed',
        title: 'The plan limit stopped this turn',
        after: null,
      },
    ]
    useSessionsStore.setState((state) => ({
      byId: {
        ...state.byId,
        [SESSION]: {
          ...state.byId[SESSION]!,
          lastTurn: {
            reason: 'limit',
            endedAt: Date.now(),
            continuesAt: Date.now() + 60_000,
          },
        },
      },
    }))
    const replica = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState({
      replicas: {
        [SESSION]: {
          ...replica,
          state: threadFromSnapshot(page),
          kept: true,
        },
      },
    })
    const view = render(<NoticeEntry sessionId={SESSION} entryId="failure" />)
    await settle()
    const stop = () =>
      Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).find(
        (button) => button.textContent?.trim() === 'Cancel auto-continue',
      )
    if (stop()) fireEvent.click(stop()!)
    expect(
      refreshes.filter((request) => request.method === 'sessions.cancelContinue'),
    ).toHaveLength(0)
    act(() =>
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(page),
            kept: undefined,
          },
        },
      }),
    )
    await settle()
    expect(stop()).toBeDefined()
    fireEvent.click(stop()!)
    expect(
      refreshes.filter((request) => request.method === 'sessions.cancelContinue'),
    ).toHaveLength(1)
  })

  it('keeps recovered error details readable while dismissal waits for the snapshot', async () => {
    const page = snapshot()
    page.entries = [
      {
        kind: 'notice',
        id: 'failure',
        severity: 'error',
        cause: 'turn_failed',
        title: 'A recovered failure',
        description: 'Full failure details',
        after: null,
      },
      page.entries[0]!,
    ]
    const replica = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState({
      replicas: {
        [SESSION]: {
          ...replica,
          state: threadFromSnapshot(page),
          kept: true,
        },
      },
    })
    const view = render(
      <TooltipProvider>
        <NoticeEntry sessionId={SESSION} entryId="failure" />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(
      view.container.querySelector<HTMLButtonElement>('.ks-recovered-notice__toggle-btn')!,
    )
    expect(view.container.textContent).toContain('Full failure details')
    expect(view.container.querySelector('.ks-recovered-notice__detail button')).not.toBeNull()
    const dismiss = () =>
      view.container.querySelector<HTMLButtonElement>('.ks-recovered-notice__dismiss')
    if (dismiss()) fireEvent.click(dismiss()!)
    expect(refreshes.filter((request) => request.method === 'sessions.dismissNotice')).toHaveLength(
      0,
    )
    act(() =>
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(page),
            kept: undefined,
          },
        },
      }),
    )
    await settle()
    expect(dismiss()?.disabled).toBe(false)
    fireEvent.click(dismiss()!)
    expect(refreshes.filter((request) => request.method === 'sessions.dismissNotice')).toHaveLength(
      1,
    )
  })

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

  it('keeps the saved item anchored when a newer latest page replaces the kept page', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 500, kept: true },
      },
    }))
    leaveThread(SESSION, { item: 'm30', entry: 'm30', offset: 18, from: 'm0', older: 100 })

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId ?? '')
          const top = index * 40 - viewport.scrollTop
          return new DOMRect(0, top, 300, 40)
        }
        return originalRect.call(this)
      })

    try {
      await settle()
      const firstRead = refreshes.find((request) => request.method === 'sessions.open')!
      const initialTarget = await scrollToMessageByEvents(viewport, content, 'm30')
      const initialTop = initialTarget.getBoundingClientRect().top
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450))
      })

      const newer = snapshot()
      newer.entries = Array.from({ length: 60 }, (_, index) => {
        const id = `m${index + 10}`
        return {
          kind: 'user' as const,
          id,
          content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
          at: index + 10,
        }
      })
      await act(async () => {
        firstRead.answer(newer)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })

      const target = content.querySelector<HTMLElement>('[data-message-id="m30"]')!
      expect(target.getBoundingClientRect().top).toBe(initialTop)
      guard.expectNoCrash('Replacing a kept reading window')
    } finally {
      layout.mockRestore()
    }
  })

  it('keeps the item reached by scrolling in the saved page at the same height after replacement', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 100, kept: true },
      },
    }))
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    guard.expectNoCrash('Mounting the manually scrolled kept page')
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId ?? '')
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })
    try {
      const target = await scrollToMessageByEvents(viewport, content, 'm30')
      const top = target.getBoundingClientRect().top
      const latest = snapshot()
      latest.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 10}`,
        content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
        at: index + 10,
      }))
      await act(async () => {
        refreshes.find((request) => request.method === 'sessions.open')!.answer(latest)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      const replacement = content.querySelector<HTMLElement>('[data-message-id="m30"]')
      expect(replacement).not.toBeNull()
      expect(
        replacement!.getBoundingClientRect().top,
        `scrollTop=${viewport.scrollTop}, marker=${content.querySelector('[data-return-item]')?.getAttribute('data-message-id')}`,
      ).toBe(top)
      guard.expectNoCrash('Keeping a manually scrolled item in place')
    } finally {
      layout.mockRestore()
    }
  })

  it('loads the older page for the manually read item when the new page no longer has it', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 100, kept: true },
      },
    }))
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId ?? '')
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })
    try {
      const target = await scrollToMessageByEvents(viewport, content, 'm30')
      const top = target.getBoundingClientRect().top
      const latest = snapshot()
      latest.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 60}`,
        content: [{ type: 'text' as const, text: `Message ${index + 60}` }],
        at: index + 60,
      }))
      latest.older = 500
      await act(async () => {
        refreshes.find((request) => request.method === 'sessions.open')!.answer(latest)
        await settle()
      })
      const olderRead = refreshes.findLast((request) => request.method === 'sessions.pageWindow')
      expect(olderRead).toBeDefined()
      await act(async () => {
        olderRead!.answer({
          entries: kept.entries,
          older: null,
          newer: null,
        })
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      const restored = content.querySelector<HTMLElement>('[data-message-id="m30"]')
      expect(restored).not.toBeNull()
      expect(restored!.getBoundingClientRect().top).toBe(top)
      expect(content.querySelector('[data-message-id="m119"]')).not.toBeNull()
      guard.expectNoCrash('Loading the page under a manually read item')
    } finally {
      layout.mockRestore()
    }
  })

  it('keeps the reader at a newer manual position instead of the saved one', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 100, kept: true },
      },
    }))
    leaveThread(SESSION, { item: 'm30', entry: 'm30', offset: 18, from: 'm0', older: 100 })
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId ?? '')
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })
    try {
      const target = await scrollToMessageByEvents(viewport, content, 'm20')
      const top = target.getBoundingClientRect().top
      const latest = snapshot()
      latest.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 10}`,
        content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
        at: index + 10,
      }))
      await act(async () => {
        refreshes.find((request) => request.method === 'sessions.open')!.answer(latest)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      const replacement = content.querySelector<HTMLElement>('[data-message-id="m20"]')
      expect(replacement).not.toBeNull()
      expect(replacement!.getBoundingClientRect().top).toBe(top)
      guard.expectNoCrash('Keeping the reader’s newer position')
    } finally {
      layout.mockRestore()
    }
  })

  it('keeps selected text anchored when the latest page replaces the saved page', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 100, kept: true },
      },
    }))
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId ?? '')
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })
    const originalGetSelection = document.getSelection.bind(document)
    const getSelection = vi.spyOn(document, 'getSelection').mockImplementation(() => {
      const selection = originalGetSelection()
      if (!selection || selection.isCollapsed) return selection
      return selection
    })
    try {
      const target = await scrollToMessageByEvents(viewport, content, 'm30')
      const top = target.getBoundingClientRect().top
      const nativeSelection = document.getSelection()!
      const selectedText = new Proxy(nativeSelection, {
        get(object, key) {
          if (key === 'isCollapsed') return false
          if (key === 'anchorNode' || key === 'focusNode') return target
          if (key === 'anchorOffset' || key === 'focusOffset') return 0
          if (key === 'collapse') return () => {}
          const value = Reflect.get(object, key, object) as unknown
          return typeof value === 'function' ? value.bind(object) : value
        },
      })
      getSelection.mockReturnValue(selectedText)
      act(() => document.dispatchEvent(new Event('selectionchange')))
      await settle()
      const latest = snapshot()
      latest.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 10}`,
        content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
        at: index + 10,
      }))
      await act(async () => {
        refreshes.find((request) => request.method === 'sessions.open')!.answer(latest)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      const replacement = content.querySelector<HTMLElement>('[data-message-id="m30"]')
      expect(replacement).not.toBeNull()
      expect(replacement!.getBoundingClientRect().top).toBe(top)
      expect(document.getSelection()?.isCollapsed).toBe(false)
      guard.expectNoCrash('Keeping a selected reading position')
    } finally {
      layout.mockRestore()
      getSelection.mockRestore()
    }
  })

  it('keeps a search-revealed item anchored when the latest page replaces the kept page', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 500, kept: true },
      },
    }))
    revealMessage({ sessionId: SESSION, entryId: 'm30', pos: 30 })

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = Array.from(content.children).indexOf(this)
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })

    try {
      await settle()
      const open = refreshes.find((request) => request.method === 'sessions.open')!
      const target = content.querySelector<HTMLElement>('[data-message-id="m30"]')!
      fireEvent.scroll(viewport)
      const initialTop = target.getBoundingClientRect().top
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450))
      })

      const latest = snapshot()
      latest.entries = Array.from({ length: 60 }, (_, index) => {
        const id = `m${index + 10}`
        return {
          kind: 'user' as const,
          id,
          content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
          at: index + 10,
        }
      })
      await act(async () => {
        open.answer(latest)
        await settle()
      })

      const after = content.querySelector<HTMLElement>('[data-message-id="m30"]')
      expect(after).not.toBeNull()
      expect(after!.getBoundingClientRect().top).toBe(initialTop)
      guard.expectNoCrash('Keeping a search-revealed item in place')
    } finally {
      layout.mockRestore()
    }
  })

  it('loads the saved item when the latest page has moved 60 messages past it', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 500, kept: true },
      },
    }))
    leaveThread(SESSION, { item: 'm30', entry: 'm30', offset: 18, from: 'm0', older: 100 })

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const firstRead = refreshes.find((request) => request.method === 'sessions.open')!
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450))
    })

    const latest = snapshot()
    latest.entries = Array.from({ length: 60 }, (_, index) => {
      const id = `m${index + 60}`
      return {
        kind: 'user' as const,
        id,
        content: [{ type: 'text' as const, text: `Message ${index + 60}` }],
        at: index + 60,
      }
    })
    await act(async () => {
      firstRead.answer(latest)
      await settle()
    })

    const olderRead = refreshes.findLast((request) => request.method === 'sessions.pageWindow')!
    expect(olderRead).toBeDefined()
    await act(async () => {
      olderRead.answer({
        entries: Array.from({ length: 60 }, (_, index) => ({
          kind: 'user' as const,
          id: `m${index}`,
          content: [{ type: 'text' as const, text: `Message ${index}` }],
          at: index,
        })),
        older: null,
        newer: null,
      })
      await settle()
    })
    expect(document.body.textContent).toContain('Message 30')
    expect(document.querySelector('[data-message-id="m30"]')).not.toBeNull()
    guard.expectNoCrash('Loading an older return target')
  })

  it('continues following the newest message when a newer latest page arrives', async () => {
    leaveThread(SESSION, null)
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 500, kept: true },
      },
    }))

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    let height = 2_500
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      get: () => height,
    })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })

    await settle()
    const open = refreshes.find((request) => request.method === 'sessions.open')!
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450))
    })
    const latest = snapshot()
    latest.entries = Array.from({ length: 120 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index + 10}`,
      content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
      at: index + 10,
    }))
    height = 5_000
    await act(async () => {
      open.answer(latest)
      await settle()
    })

    expect(viewport.scrollTop).toBe(height - viewport.clientHeight)
    expect(document.body.textContent).toContain('Message 129')
    guard.expectNoCrash('Following the latest session message')
  })

  it.each(['wheel without a scroll event', 'the End key'])(
    'keeps following the end after %s while a kept page is replaced',
    async (intent) => {
      leaveThread(SESSION, null)
      const kept = snapshot()
      kept.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index}`,
        content: [{ type: 'text' as const, text: `Message ${index}` }],
        at: index,
      }))
      const existing = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState((current) => ({
        replicas: {
          ...current.replicas,
          [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 500, kept: true },
        },
      }))

      const guard = mountGuard()
      render(<SessionView sessionId={SESSION} />, guard.rootOptions)
      await settle()
      const viewport = document.querySelector<HTMLElement>(
        '[data-kettu-region="thread"] [aria-label]',
      )!
      let height = 2_500
      let scrollTop = 0
      Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
      Object.defineProperty(viewport, 'scrollTop', {
        configurable: true,
        get: () => scrollTop,
        set: (top: number) => {
          scrollTop = top
        },
      })
      Object.defineProperty(viewport, 'scrollHeight', {
        configurable: true,
        get: () => height,
      })
      Object.defineProperty(viewport, 'scrollTo', {
        configurable: true,
        value: ({ top }: { top: number }) => {
          viewport.scrollTop = top
        },
      })

      await settle()
      viewport.scrollTop = height - viewport.clientHeight
      fireEvent.scroll(viewport)
      await settle()
      const open = refreshes.find((request) => request.method === 'sessions.open')!
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      if (intent === 'wheel without a scroll event') {
        fireEvent.wheel(viewport, { deltaY: 40 })
      } else {
        fireEvent.keyDown(viewport, { key: 'End' })
      }

      const latest = snapshot()
      latest.entries = Array.from({ length: 120 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 10}`,
        content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
        at: index + 10,
      }))
      height = 5_000
      await act(async () => {
        open.answer(latest)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })

      expect(viewport.scrollTop).toBe(height - viewport.clientHeight)
      expect(document.body.textContent).toContain('Message 129')
      guard.expectNoCrash('Following the end after a kept page is replaced')
    },
  )

  it('stays at the end after scrolling back from a kept-page position before replacement', async () => {
    leaveThread(SESSION, null)
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 500, kept: true },
      },
    }))

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    let height = 2_500
    let scrollTop = 0
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (top: number) => {
        scrollTop = top
      },
    })
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      get: () => height,
    })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId)
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })

    try {
      await settle()
      viewport.scrollTop = height - viewport.clientHeight
      const open = refreshes.find((request) => request.method === 'sessions.open')!
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      await scrollToMessageByEvents(viewport, content, 'm30')
      viewport.scrollTop = height - viewport.clientHeight
      fireEvent.scroll(viewport)
      await settle()
      fireEvent.wheel(viewport, { deltaY: 40 })

      const latest = snapshot()
      latest.entries = Array.from({ length: 120 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 10}`,
        content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
        at: index + 10,
      }))
      height = 5_000
      await act(async () => {
        open.answer(latest)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })

      expect(viewport.scrollTop).toBe(height - viewport.clientHeight)
      expect(document.body.textContent).toContain('Message 129')
      guard.expectNoCrash('Following the end after returning to it')
    } finally {
      layout.mockRestore()
    }
  })

  it.each([
    { label: 'small upward wheel steps', input: 'wheel' as const, step: 10, count: 5 },
    { label: 'ArrowUp steps', input: 'ArrowUp' as const, step: 30, count: 3 },
  ])(
    'does not pull back to the end during $label on a kept page and keeps the scrolled item on replacement',
    async ({ input, step, count }) => {
      leaveThread(SESSION, null)
      const kept = snapshot()
      kept.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index}`,
        content: [{ type: 'text' as const, text: `Message ${index}` }],
        at: index,
      }))
      const existing = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState((current) => ({
        replicas: {
          ...current.replicas,
          [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 500, kept: true },
        },
      }))

      const guard = mountGuard()
      render(<SessionView sessionId={SESSION} />, guard.rootOptions)
      await settle()
      const viewport = document.querySelector<HTMLElement>(
        '[data-kettu-region="thread"] [aria-label]',
      )!
      const content = document.querySelector<HTMLElement>('.ks-thread__column')!
      let height = 2_400
      let scrollTop = 0
      Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
      Object.defineProperty(viewport, 'scrollTop', {
        configurable: true,
        get: () => scrollTop,
        set: (top: number) => {
          scrollTop = top
        },
      })
      Object.defineProperty(viewport, 'scrollHeight', {
        configurable: true,
        get: () => height,
      })
      Object.defineProperty(viewport, 'scrollTo', {
        configurable: true,
        value: ({ top }: { top: number }) => {
          viewport.scrollTop = top
        },
      })
      const originalRect = HTMLElement.prototype.getBoundingClientRect
      const layout = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          if (this === viewport) return new DOMRect(0, 0, 500, 500)
          if (this.parentElement === content && this.dataset.messageId) {
            const index = relativeMessageIndex(this.dataset.messageId)
            return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
          }
          return originalRect.call(this)
        })

      try {
        await settle()
        const end = height - viewport.clientHeight
        viewport.scrollTop = end
        fireEvent.scroll(viewport)
        await settle()
        const open = refreshes.find((request) => request.method === 'sessions.open')!
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 450))
        })

        for (let i = 1; i <= count; i++) {
          if (input === 'wheel') {
            fireEvent.wheel(viewport, { deltaY: -step })
          } else {
            fireEvent.keyDown(viewport, { key: 'ArrowUp' })
          }
          viewport.scrollTop -= step
          fireEvent.scroll(viewport)
          await settle()
          expect(viewport.scrollTop).toBe(end - step * i)
        }

        const reading = Array.from(content.children).find(
          (child): child is HTMLElement =>
            child instanceof HTMLElement &&
            Boolean(child.dataset.messageId) &&
            child.getBoundingClientRect().bottom > 0,
        )!
        expect(reading).toBeDefined()
        const readingId = reading.dataset.messageId!
        const readingTop = reading.getBoundingClientRect().top

        const latest = snapshot()
        latest.entries = Array.from({ length: 120 }, (_, index) => ({
          kind: 'user' as const,
          id: `m${index + 10}`,
          content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
          at: index + 10,
        }))
        height = 4_800
        await act(async () => {
          open.answer(latest)
          await settle()
          await new Promise((resolve) => setTimeout(resolve, 450))
        })

        const replacement = content.querySelector<HTMLElement>(`[data-message-id="${readingId}"]`)
        expect(replacement).not.toBeNull()
        expect(replacement!.getBoundingClientRect().top).toBe(readingTop)
        expect(viewport.scrollTop).not.toBe(height - viewport.clientHeight)
        guard.expectNoCrash('Scrolling up from the end of a kept page')
      } finally {
        layout.mockRestore()
      }
    },
  )

  it('holds session-changing controls until the host snapshot arrives', async () => {
    const allKinds: ThreadEntry[] = [
      { kind: 'user', id: 'user', content: [] },
      { kind: 'agent', id: 'agent', markdown: '', attachments: [], streaming: false },
      { kind: 'thought', id: 'thought', markdown: '', streaming: false },
      { kind: 'tool', id: 'tool', permission: {} },
      { kind: 'subagent', id: 'subagent', sessionId: 'child' },
      { kind: 'session_started', id: 'started', sessionId: 'child', after: null },
      { kind: 'session_message', id: 'message', senderId: null, content: [] },
      { kind: 'plan', id: 'plan', items: [] },
      { kind: 'notice', id: 'notice', severity: 'error', title: '', cause: 'agent_stopped' },
      { kind: 'compaction', id: 'compaction', status: 'in_progress', summary: '' },
      { kind: 'turn_end', id: 'turn-end', stopReason: 'complete', durationMs: 0 },
      {
        kind: 'takeover',
        id: 'takeover',
        agentId: 'claude-code',
        turns: 0,
        omitted: 0,
        carried: '',
        after: null,
      },
      { kind: 'git', id: 'git', event: 'branch', branch: 'main' },
      {
        kind: 'artifact',
        id: 'artifact',
        artifactId: 'artifact',
        title: 'Artifact',
        action: 'create',
        version: 1,
        writes: 1,
        after: null,
      },
      { kind: 'browser_origin', id: 'browser', decision: null },
      { kind: 'control_ask', id: 'control', outcome: null },
      { kind: 'control_note', id: 'control-note' },
      { kind: 'device_access', id: 'device', decision: null },
      { kind: 'surface_access', id: 'surface', decision: null },
      { kind: 'computer_app', id: 'app', decision: null },
      { kind: 'computer_setup', id: 'setup', outcome: null },
      { kind: 'file_access', id: 'file', source: 'tool', outcome: null },
      { kind: 'project_mcp', id: 'project-mcp', decision: null },
      { kind: 'project_hooks', id: 'project-hooks', decision: null },
      { kind: 'problem_report', id: 'report', outcome: null },
      { kind: 'memory', id: 'memory', status: 'proposed' },
      { kind: 'market_publish', id: 'publish', auto: false, outcome: null },
      { kind: 'settings_change', id: 'settings', asked: true, outcome: null },
      { kind: 'routine_change', id: 'routine', outcome: null },
      { kind: 'mcp_change', id: 'mcp-change', outcome: null },
      { kind: 'extension_change', id: 'extension', outcome: null },
      { kind: 'bot_change', id: 'bot-change', outcome: null },
      { kind: 'bot_target_access', id: 'target', outcome: null },
      { kind: 'bot_dispatch', id: 'dispatch', status: 'waiting_host' },
      { kind: 'bot_work_request', id: 'work', permission: {} },
      {
        kind: 'bot_handoff',
        id: 'handoff',
        botId: 'bot',
        botName: 'Bot',
        botHandle: 'bot',
        botSessionId: null,
        prompt: '',
        status: 'sent',
        summary: null,
        after: null,
      },
      { kind: 'bot_channel_reply', id: 'channel-reply', state: 'waiting' },
      { kind: 'bot_receipt', id: 'receipt', botId: 'bot', jobs: [] },
      {
        kind: 'bot_notice',
        id: 'bot-notice',
        botId: 'bot',
        requestId: 'request',
        sourceKind: 'user',
        sourceLabel: 'Chat',
        senderLabel: null,
        asked: '',
        job: {} as never,
        after: null,
      },
      { kind: 'bot_event', id: 'bot-event', botId: 'bot', botName: 'Bot', event: 'paused', at: 0 },
      { kind: 'bot_ssh_access', id: 'bot-ssh', outcome: null },
      { kind: 'bot_delivery', id: 'bot-delivery', delivery: {} as never },
      { kind: 'task_delivery', id: 'task-delivery' },
      {
        kind: 'plugin_denial',
        id: 'plugin-denial',
        pluginId: 'plugin',
        plugin: 'Plugin',
        request: '',
        reason: '',
        after: null,
      },
      { kind: 'remote_delegation', id: 'delegation' },
      { kind: 'genui', id: 'genui', status: 'active' },
      { kind: 'decision', id: 'decision', status: 'waiting' },
      { kind: 'ssh_access', id: 'ssh-access', outcome: null },
      { kind: 'ssh_exec', id: 'ssh-exec', phase: 'pending_exec', outcome: null },
      { kind: 'ssh_alert', id: 'ssh-alert' },
    ] as unknown as ThreadEntry[]
    const filtered = shownPage({ ...snapshot(), entries: allKinds })
    expect(filtered.entries.map((entry) => entry.id)).toEqual([
      'user',
      'agent',
      'thought',
      'tool',
      'subagent',
      'started',
      'message',
      'plan',
      'notice',
      'compaction',
      'turn-end',
      'takeover',
      'git',
      'artifact',
      'control-note',
      'dispatch',
      'handoff',
      'receipt',
      'bot-notice',
      'bot-event',
      'bot-delivery',
      'task-delivery',
      'plugin-denial',
      'delegation',
      'ssh-alert',
    ])
    expect(filtered.entries.find((entry) => entry.kind === 'tool')).toMatchObject({
      permission: null,
    })
    leaveThread(SESSION, {
      item: 'tail-0',
      entry: 'tail-0',
      offset: 18,
      from: 'tail-0',
      older: 500,
    })
    const mode: ConfigOption = {
      id: 'permission-mode',
      name: 'Permission mode',
      category: 'mode',
      type: 'select',
      value: 'ask',
      choices: [
        { value: 'ask', name: 'Ask' },
        { value: 'accept-edits', name: 'Accept edits' },
      ],
    }
    const setting: ConfigOption = {
      id: 'temperature',
      name: 'Temperature',
      category: 'other',
      type: 'select',
      value: '0.2',
      choices: [
        { value: '0.2', name: '0.2' },
        { value: '0.8', name: '0.8' },
      ],
    }
    const reply: ThreadEntry = {
      kind: 'agent',
      id: 'fork-reply',
      markdown: 'Saved reply',
      attachments: [],
      streaming: false,
    }
    const change = {
      kind: 'tool',
      id: 'undo-change',
      title: 'Edit file',
      toolKind: 'edit',
      status: 'completed',
      content: [
        {
          type: 'diff',
          path: 'file.ts',
          oldText: '',
          newText: '',
          hunks: [
            { oldStart: 1, newStart: 1, oldText: 'before', newText: 'after' },
            { oldStart: 3, newStart: 3, oldText: 'last', newText: 'last changed' },
          ],
        },
      ],
      locations: [],
      permission: null,
      permissionResult: null,
    } as const
    const mainPage = snapshot()
    mainPage.entries = [...mainPage.entries, reply]
    const existing = useThreadsStore.getState().replicas[SESSION]!
    const state = threadFromSnapshot(mainPage)
    const editPage = snapshot()
    editPage.session = { ...editPage.session, id: EDITING_SESSION }
    const editableEntry = {
      kind: 'user' as const,
      id: 'editable-user',
      content: [{ type: 'text' as const, text: 'Edit this message' }],
      at: 1,
    }
    editPage.session.status = 'ready'
    editPage.entries = [editableEntry, change as unknown as ThreadEntry]
    const editExisting: Replica = {
      ...existing,
      state: threadFromSnapshot(editPage),
      kept: true,
    }
    useAgentsStore.setState((current) => ({
      byId: {
        ...current.byId,
        'claude-code': {
          ...current.byId['claude-code']!,
          capabilities: { ...current.byId['claude-code']!.capabilities, rewind: true },
        },
      },
    }))
    const editSummary = {
      ...useSessionsStore.getState().byId[SESSION]!,
      id: EDITING_SESSION,
      status: 'ready' as const,
    }
    useSessionsStore.getState().upsert(editSummary)
    learnSessionHosts('studio', [SESSION, EDITING_SESSION])
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: {
          ...existing,
          state: {
            ...state,
            session: {
              ...state.session,
              status: 'running',
              turnStartedAt: 1,
              config: [mode, setting],
            },
          },
          kept: true,
        },
        [EDITING_SESSION]: editExisting,
      },
    }))
    useSessionsStore.getState().upsert({
      ...useSessionsStore.getState().byId[SESSION]!,
      status: 'running',
    })

    const guard = mountGuard()
    render(
      <>
        <SessionView sessionId={SESSION} />
        <ReplyFooter
          replyKey="fork-reply"
          sessionId={SESSION}
          projectPath="/Users/me/code/app"
          agentIds={['fork-reply']}
          toolIds={[]}
          endId={null}
          latest
        />
        <div data-kept-user-actions>
          <UserActions
            sessionId={EDITING_SESSION}
            entryId="editable-user"
            content={editableEntry.content}
            at={editableEntry.at}
          />
        </div>
        <ChangesCard
          sessionId={EDITING_SESSION}
          projectPath="/Users/me/code/app"
          toolIds={['undo-change']}
        />
        <DropdownMenu defaultOpen>
          <DropdownMenuContent>
            <SessionMenuItems
              summary={useSessionsStore.getState().byId[SESSION]!}
              place="row"
              onNewSubSession={() => {}}
              onDelete={() => {}}
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu defaultOpen>
          <DropdownMenuContent>
            <MultiSessionMenuItems ids={[SESSION]} onDelete={() => {}} />
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
      guard.rootOptions,
    )
    await settle()
    const stop = document.querySelector<HTMLButtonElement>('button[data-stop]')
    const approval = document.querySelector<HTMLButtonElement>('.kettu-composer .ui-ccc__approval')
    const model = document.querySelector<HTMLButtonElement>('.kettu-composer .ui-mdpc__trigger')
    const option = document.querySelector<HTMLButtonElement>('.kettu-composer .kettu-option')
    expect(stop).not.toBeNull()
    expect(stop!.disabled).toBe(true)
    expect(approval?.disabled).toBe(true)
    expect(model?.disabled).toBe(true)
    expect(option?.disabled).toBe(true)
    expect(document.querySelector('[data-kept-user-actions] .ui-mac__btn--edit')).toBeNull()
    expect(refreshes.some((request) => request.method === 'sessions.rewind')).toBe(false)
    const forks = Array.from(document.querySelectorAll<HTMLButtonElement>('.ui-mac__btn--fork'))
    const undo = document.querySelector<HTMLButtonElement>('button[data-changes-undo]')
    expect(forks.length).toBeGreaterThan(0)
    expect(forks.every((fork) => fork.getAttribute('aria-disabled') === 'true')).toBe(true)
    expect(undo).not.toBeNull()
    expect(undo!.disabled).toBe(true)
    const menuStops = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).filter((item) => item.textContent?.trim().startsWith('Stop'))
    expect(menuStops.length).toBeGreaterThanOrEqual(2)

    fireEvent.click(stop!)
    fireEvent.click(approval!)
    fireEvent.click(model!)
    fireEvent.click(option!)
    forks.forEach((fork) => fireEvent.click(fork))
    fireEvent.click(undo!)
    menuStops.forEach((stopItem) => fireEvent.click(stopItem))
    fireEvent.keyDown(window, { key: 'Escape' })
    await settle()
    const allowedRequests = new Set([
      'host.shortage.watch',
      'providers.list',
      'agentProviders.listAll',
      'plugins.refs',
      'browser.tabs',
      'roles.list',
      'commands.list',
      'sessions.open',
      'sessions.archivedStats',
      'projects.noProject',
      'files.list',
      'sessions.outline',
    ])
    expect(
      refreshes
        .filter((request) => !allowedRequests.has(request.method))
        .map((request) => request.method),
    ).toEqual([])

    const fresh = snapshot()
    fresh.entries = [...fresh.entries, reply]
    fresh.session = {
      ...fresh.session,
      status: 'running',
      turnStartedAt: 1,
      config: [mode, setting],
    }
    await act(async () => {
      refreshes.find((request) => request.method === 'sessions.open')!.answer(fresh)
      useThreadsStore.setState((current) => ({
        replicas: {
          ...current.replicas,
          [EDITING_SESSION]: {
            ...current.replicas[EDITING_SESSION]!,
            state: threadFromSnapshot(editPage),
            kept: undefined,
          },
        },
      }))
      await settle()
    })
    const edit = document.querySelector<HTMLButtonElement>(
      '[data-kept-user-actions] .ui-mac__btn--edit',
    )
    expect(edit).not.toBeNull()
    fireEvent.click(edit!)
    await settle()
    expect(document.querySelector('.kettu-edit-pop')).not.toBeNull()
    expect(refreshes.some((request) => request.method === 'sessions.rewind')).toBe(false)
    await act(async () => {
      useThreadsStore.setState((current) => ({
        replicas: {
          ...current.replicas,
          [EDITING_SESSION]: {
            ...current.replicas[EDITING_SESSION]!,
            state: threadFromSnapshot(editPage),
          },
        },
      }))
      await settle()
    })
    expect(document.querySelector('.kettu-edit-pop')).toBeNull()
    expect(refreshes.some((request) => request.method === 'sessions.rewind')).toBe(false)
    expect(document.querySelector<HTMLButtonElement>('button[data-stop]')?.disabled).toBe(false)
    expect(
      document.querySelector<HTMLButtonElement>('.kettu-composer .ui-ccc__approval')?.disabled,
    ).toBe(false)
    expect(
      document.querySelector<HTMLButtonElement>('.kettu-composer .ui-mdpc__trigger')?.disabled,
    ).toBe(false)
    expect(
      document.querySelector<HTMLButtonElement>('.kettu-composer .kettu-option')?.disabled,
    ).toBe(false)
    expect(
      Array.from(document.querySelectorAll<HTMLButtonElement>('.ui-mac__btn--fork')).every(
        (fork) => fork.getAttribute('aria-disabled') === null,
      ),
    ).toBe(true)
    expect(undo!.disabled).toBe(false)
    const freshMenuStops = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).filter((item) => item.textContent?.trim().startsWith('Stop'))
    expect(freshMenuStops.every((item) => item.getAttribute('data-disabled') === null)).toBe(true)
    guard.expectNoCrash('Re-enabling controls after a snapshot')
  })

  it('keeps message sending available on a kept page', async () => {
    const guard = mountGuard()
    render(
      <TooltipProvider>
        <Composer
          sessionId={SESSION}
          agentName="Claude Code"
          trayAgentId="claude-code"
          trayHostId={null}
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    writeDraft(SESSION, 'A message from the kept page')
    act(() => emitAppEvent({ kind: 'draft-written', draft: SESSION }))
    await settle()

    const send = document.querySelector<HTMLButtonElement>(
      `.kettu-composer[data-composer-session="${SESSION}"] [data-kettu-slot="composer-send"]`,
    )
    expect(send).not.toBeNull()
    expect(send!.disabled).toBe(false)
    act(() => send!.click())
    await settle()

    const queued = refreshes.find((request) => request.method === 'sessions.queue')
    expect(
      queued,
      `input=${send!.closest<HTMLElement>('.kettu-composer')?.querySelector('[contenteditable="true"]')?.textContent}; ` +
        `requests=${refreshes.map((request) => request.method)}; ` +
        `status=${useThreadsStore.getState().replicas[SESSION]?.state?.session.status}; ` +
        `kept=${useThreadsStore.getState().replicas[SESSION]?.kept}`,
    ).toBeDefined()
    await act(async () => {
      queued!.answer({ itemId: 'kept-message' })
      await settle()
    })
    expect(refreshes.filter((request) => request.method === 'sessions.queue')).toHaveLength(1)
    guard.expectNoCrash('Sending from a kept page')
  })

  it('holds side-chat and preview stop and clear actions until the snapshot arrives', async () => {
    const kept = snapshot()
    kept.session = {
      ...kept.session,
      status: 'running',
      turnStartedAt: 1,
      sideChat: {
        route: 'fork',
        answerAgent: null,
        entries: [
          {
            id: 'side-entry',
            question: 'Explain this',
            quote: null,
            agentId: 'claude-code',
            route: 'fork',
            status: 'answering',
            answer: 'Working',
            steps: [],
            saw: null,
            error: null,
            askedAt: 1,
            answeredAt: null,
          },
        ],
        queue: [],
        canSteer: true,
      },
    }
    const replica = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState({
      replicas: {
        [SESSION]: {
          ...replica,
          state: threadFromSnapshot(kept),
          kept: true,
        },
      },
    })
    const guard = mountGuard()
    const view = render(
      <TooltipProvider>
        <SideChatPane sessionId={SESSION} />
        <PreviewFloatingChat
          panel="test-preview"
          sessionId={SESSION}
          paneRef={{ current: document.createElement('div') }}
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    setPreviewChatMode('test-preview', 'expanded')
    await settle()
    const clear = view.container.querySelector<HTMLButtonElement>('[aria-label="Clear"]')!
    const sideStop = view.container.querySelector<HTMLButtonElement>('.kc-stop')!
    const previewStopWhileKept = view.container.querySelector<HTMLButtonElement>(
      '[data-preview-chat-stop]',
    )!
    void unqueueSide(SESSION, 'queued-side')
    void steerSide(SESSION, 'queued-side')
    fireEvent.click(clear)
    fireEvent.click(sideStop)
    fireEvent.click(previewStopWhileKept)
    expect(
      refreshes.filter((request) =>
        [
          'sessions.sideClear',
          'sessions.sideStop',
          'sessions.cancel',
          'sessions.sideUnqueue',
          'sessions.sideSteer',
        ].includes(request.method),
      ),
    ).toHaveLength(0)
    void askSide(SESSION, 'A side-chat question', null)
    setPreviewChatDraft(SESSION, 'A preview-chat question')
    await settle()
    const previewSend = view.container.querySelector<HTMLButtonElement>('[data-preview-chat-send]')!
    expect(previewSend.disabled).toBe(false)
    fireEvent.click(previewSend)
    expect(
      refreshes
        .filter((request) => ['sessions.sideAsk', 'sessions.queue'].includes(request.method))
        .map((request) => request.method)
        .sort(),
    ).toEqual(['sessions.queue', 'sessions.sideAsk'])
    refreshes
      .find((request) => request.method === 'sessions.queue')!
      .answer({ itemId: 'side-send' })
    await settle()
    act(() =>
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(kept),
            kept: undefined,
          },
        },
      }),
    )
    await settle()
    const currentClear = view.container.querySelector<HTMLButtonElement>('[aria-label="Clear"]')!
    const currentSideStop = view.container.querySelector<HTMLButtonElement>('.kc-stop')!
    const currentPreviewStop = view.container.querySelector<HTMLButtonElement>(
      '[data-preview-chat-stop]',
    )!
    expect(currentClear.disabled).toBe(false)
    expect(currentSideStop.disabled).toBe(false)
    expect(currentPreviewStop.disabled).toBe(false)
    fireEvent.click(currentClear)
    fireEvent.click(currentSideStop)
    fireEvent.click(currentPreviewStop)
    void unqueueSide(SESSION, 'queued-side')
    void steerSide(SESSION, 'queued-side')
    expect(
      refreshes
        .filter((request) =>
          [
            'sessions.sideClear',
            'sessions.sideStop',
            'sessions.cancel',
            'sessions.sideUnqueue',
            'sessions.sideSteer',
          ].includes(request.method),
        )
        .map((request) => request.method)
        .sort(),
    ).toEqual([
      'sessions.cancel',
      'sessions.sideClear',
      'sessions.sideSteer',
      'sessions.sideStop',
      'sessions.sideUnqueue',
    ])
    guard.expectNoCrash('Restoring side-chat and preview actions')
  })

  it('disables row-menu session actions while its page is kept', async () => {
    const summary = useSessionsStore.getState().byId[SESSION]!
    const guard = mountGuard()
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuContent>
          <SessionMenuItems
            summary={summary}
            place="row"
            onNewSubSession={() => {}}
            onDelete={() => {}}
          />
        </DropdownMenuContent>
      </DropdownMenu>,
      guard.rootOptions,
    )
    await settle()

    const stop = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.trim().startsWith('Stop'),
    )
    expect(stop).toBeDefined()
    expect(stop?.getAttribute('data-disabled')).toBe('')
    fireEvent.click(stop!)
    expect(refreshes.some((request) => request.method === 'sessions.cancel')).toBe(false)
    guard.expectNoCrash('Disabled session row menu')
  })

  it('disables batch stop while a selected session still shows its kept page', async () => {
    const guard = mountGuard()
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuContent>
          <MultiSessionMenuItems ids={[SESSION]} onDelete={() => {}} />
        </DropdownMenuContent>
      </DropdownMenu>,
      guard.rootOptions,
    )
    await settle()

    const stop = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.trim().startsWith('Stop'),
    )
    expect(stop).toBeDefined()
    expect(stop?.getAttribute('data-disabled')).toBe('')
    fireEvent.click(stop!)
    expect(refreshes.some((request) => request.method === 'sessions.cancel')).toBe(false)
    guard.expectNoCrash('Disabled batch session stop')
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

  it('lets an offline kept page scroll to its first entry after the saved position is placed', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 100 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index}`,
      content: [{ type: 'text' as const, text: `Message ${index}` }],
      at: index,
    }))
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 100, kept: true },
      },
    }))
    leaveThread(SESSION, { item: 'm79', entry: 'm79', offset: 18, from: 'm0', older: 100 })
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    const content = document.querySelector<HTMLElement>('.ks-thread__column')!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === viewport) return new DOMRect(0, 0, 500, 500)
        if (this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId ?? '')
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })
    try {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      expect(content.querySelector('[data-return-item]')?.getAttribute('data-message-id')).toBe(
        'm79',
      )
      for (let attempt = 0; attempt < 12; attempt++) {
        viewport.scrollTop = Math.max(0, viewport.scrollTop - 300)
        fireEvent.wheel(viewport, { deltaY: -300 })
        fireEvent.scroll(viewport)
        await settle()
        if (attempt === 0) expect(content.querySelector('[data-return-item]')).toBeNull()
      }
      expect(content.querySelector('[data-message-id="m0"]')).not.toBeNull()
      expect(content.querySelector('[data-return-item]')).toBeNull()
      expect(viewport.scrollTop).toBe(0)
      guard.expectNoCrash('Scrolling an offline kept page')
    } finally {
      layout.mockRestore()
    }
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

  it('does not restore the old anchor after a reader selects text before the host snapshot', async () => {
    leaveThread(SESSION, {
      item: 'tail-10',
      entry: 'tail-10',
      offset: 18,
      from: 'tail-0',
      older: 500,
    })
    const guard = mountGuard()
    render(
      <Thread
        sessionId={SESSION}
        projectPath="/Users/me/code/app"
        agentName="Claude Code"
        working={false}
        commenting={false}
      />,
      guard.rootOptions,
    )
    await settle()
    const selected = document.querySelector<HTMLElement>('[data-message-id="tail-10"]')!
    const nativeSelection = document.getSelection()!
    const selectedText = new Proxy(nativeSelection, {
      get(target, key) {
        if (key === 'isCollapsed') return false
        if (key === 'anchorNode' || key === 'focusNode') return selected
        if (key === 'anchorOffset' || key === 'focusOffset') return 0
        if (key === 'collapse') return () => {}
        const value = Reflect.get(target, key, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const getSelection = vi.spyOn(document, 'getSelection').mockReturnValue(selectedText)
    act(() => document.dispatchEvent(new Event('selectionchange')))
    await settle()

    await act(async () => {
      const latest = snapshot()
      latest.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 10}`,
        content: [{ type: 'text' as const, text: `Message ${index + 10}` }],
        at: index + 10,
      }))
      const current = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState((state) => ({
        replicas: {
          ...state.replicas,
          [SESSION]: {
            ...current,
            state: threadFromSnapshot(latest),
            kept: undefined,
            status: 'ready',
          },
        },
      }))
      await settle()
    })
    expect(document.querySelector('[data-return-item]')).toBeNull()
    expect(refreshes.some((request) => request.method === 'sessions.pageWindow')).toBe(false)
    getSelection.mockRestore()
    guard.expectNoCrash('Keeping a reader selection')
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
