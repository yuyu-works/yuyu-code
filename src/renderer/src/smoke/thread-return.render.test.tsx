import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotHandoffView, BotRequest, BotView } from '@shared/bots'
import type { SessionWorktree } from '@shared/git'
import {
  threadFromSnapshot,
  type AgentId,
  type BotHandoffEntry,
  type BotReceiptJob,
  type ConfigOption,
  type DecisionEntry,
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
import LegacySideChat from '@renderer/features/side-window/legacy-side'
import { DiffAskBar } from '@renderer/features/files/diff-ask-bar'
import { PreviewFloatingChat } from '@renderer/features/files/preview-floating-chat'
import { Composer } from '@renderer/features/session/composer/composer'
import { ChangesCard } from '@renderer/features/session/entries/changes-card'
import { NoticeEntry } from '@renderer/features/session/entries/basic'
import { DecisionThreadCard } from '@renderer/features/session/decision/decision-card'
import { HandoffResultCard } from '@renderer/features/session/entries/handoff-cards'
import { ReplyFooter, UserActions } from '@renderer/features/session/entries/message-actions'
import {
  PersonalHandoffTicket,
  PersonalWorkTicket,
} from '@renderer/features/session/entries/personal-routing-ticket'
import { GenUiEntry } from '@renderer/features/session/genui/genui-card'
import { SessionHeader } from '@renderer/features/session/session-header'
import { TrayStateContext } from '@renderer/features/session/tray-state-context'
import { WorktreeState } from '@renderer/features/session/worktree/worktree-state'
import { MultiSessionMenuItems, SessionMenuItems } from '@renderer/features/sidebar/session-menu'
import {
  closeRemoval,
  useWorktreeRemoval,
} from '@renderer/features/worktrees/remove-worktree-model'
import { applyLanguage } from '@renderer/lib/i18n'
import { learnSessionHosts } from '@renderer/lib/host'
import { leaveThread } from '@renderer/features/session/reading-position'
import { canTrimHistory } from '@renderer/features/session/live-history-guard'
import { setDraftDelegateTarget } from '@renderer/features/session/composer/delegation'
import { clearDraft, readDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import { revealMessage, useRevealStore } from '@renderer/stores/reveal'
import { forgetSession, rewatchAll, useThreadsStore, type Replica } from '@renderer/stores/threads'
import { useAgentsStore } from '@renderer/stores/agents'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import type { MarketServer } from '@shared/marketplace'
import { LOCAL_CONFIRM_WAITS_MS } from '@shared/pending-send'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { ListingPage } from '@renderer/features/marketplace/listing'
import { onHost } from '@renderer/lib/host-paths'
import { scopeOfHost } from '@renderer/stores/host-scope'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useViewStore } from '@renderer/stores/view'
import { shownPage } from '@renderer/stores/session-pages'
import {
  addPreviewChatContext,
  resetPreviewChatStore,
  setPreviewChatDraft,
  setPreviewChatMode,
  usePreviewChatStore,
} from '@renderer/stores/preview-chat'
import { askSide, steerSide, unqueueSide } from '@renderer/stores/side-chat'
import { retrySession } from '@renderer/app/actions'
import { emitAppEvent } from '@renderer/app/events'
import { mountGuard, seedStores, settle } from './fixtures'

const SESSION = 'running'
const EDITING_SESSION = 'editing'
const threadRenderProbe = { count: 0 }
const originalMessageScrollerContent = messageScroller.MessageScrollerContent

let refreshes: {
  method: string
  params?: unknown
  answer(result: unknown): void
  fail(error: unknown): void
}[] = []
let restoreMessageScrollerSpy = (): void => {}

MotionGlobalConfig.skipAnimations = true

// happy-dom reports selection changes during CodeMirror's own update, unlike a browser.
document.addEventListener('selectionchange', (event) => {
  const node = document.getSelection()?.anchorNode
  const element = node instanceof Element ? node : node?.parentElement
  if (element?.closest('.cm-editor, .ProseMirror, [contenteditable="true"]')) {
    event.stopImmediatePropagation()
  }
})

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
  const request = (method: string, params?: unknown) => {
    if (method === 'sessions.watch') return Promise.resolve(undefined)
    return new Promise((answer, fail) => refreshes.push({ method, params, answer, fail }))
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

afterEach(async () => {
  cleanup()
  affectToast.dismiss()
  await new Promise((resolve) => setTimeout(resolve, 450))
  restoreMessageScrollerSpy()
  restoreMessageScrollerSpy = () => {}
  clearDraft(SESSION)
  setDraftDelegateTarget(SESSION, null)
  closeRemoval()
  useRevealStore.setState({ target: null })
  forgetSession(SESSION)
  refreshes = []
})

describe('earlier page prefetch', () => {
  const pages = () => refreshes.filter((request) => request.method === 'sessions.page')

  async function mount(working = false, returning = false) {
    leaveThread(
      SESSION,
      returning
        ? { item: 'tail-10', entry: 'tail-10', offset: 0, from: 'tail-1', older: 500 }
        : null,
    )
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...current.replicas[SESSION]!, status: 'ready', kept: undefined },
      },
    }))
    const guard = mountGuard()
    const { unmount } = render(
      <Thread
        sessionId={SESSION}
        projectPath="/Users/me/code/app"
        agentName="Claude Code"
        working={working}
        commenting={false}
      />,
      guard.rootOptions,
    )
    const view = document.querySelector<HTMLElement>('[data-kettu-region="thread"] [aria-label]')!
    Object.defineProperties(view, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 2400 },
    })
    view.scrollTop = 1900
    await settle()
    const scroll = async (to: number) => {
      fireEvent.wheel(view, { deltaY: to - view.scrollTop })
      view.scrollTop = to
      fireEvent.scroll(view)
      await settle()
    }
    return { view, scroll, unmount }
  }

  it('requests once on the way up, keeps the visible rows and stops at the beginning', async () => {
    const { view, scroll } = await mount()
    expect(pages()).toHaveLength(0)
    await scroll(1600)
    expect(pages()).toHaveLength(0)
    await scroll(800)
    expect(pages()).toHaveLength(0)
    await scroll(650)
    expect(pages()).toHaveLength(1)
    expect(pages()[0]!.params).toMatchObject({ before: 500 })
    await scroll(550)
    expect(pages()).toHaveLength(1)
    const first = () => view.querySelector('[data-message-id]')
    const row = first()
    expect(row).not.toBeNull()
    await act(async () => {
      pages()[0]!.answer({ entries: [{ ...snapshot().entries[0], id: 'before' }], older: null })
    })
    await settle()
    expect(first()).toBe(row)
    expect(view.scrollTop).toBe(550)
    await scroll(0)
    expect(view.querySelector('[data-message-id="before"]')).not.toBeNull()
    expect(pages()).toHaveLength(1)
  })

  it('does not speculate on output, restoration or downward motion', async () => {
    const active = await mount(true)
    await active.scroll(650)
    expect(pages()).toHaveLength(0)
    active.unmount()
    const { view, scroll } = await mount(false, true)
    view.scrollTop = 500
    fireEvent.scroll(view)
    await settle()
    await scroll(650)
    expect(pages()).toHaveLength(0)
  })

  it('does not use a queued top check to fetch past a fast page', async () => {
    const page = snapshot()
    const existing = useThreadsStore.getState().replicas[SESSION]!
    const state = threadFromSnapshot({ ...page, entries: page.entries.slice(-12) })
    useThreadsStore.setState({ replicas: { [SESSION]: { ...existing, state } } })
    const { view, scroll } = await mount()
    await scroll(650)
    expect(pages()).toHaveLength(1)
    await act(async () => {
      fireEvent.wheel(view, { deltaY: -650 })
      view.scrollTop = 0
      fireEvent.scroll(view)
      const entries = page.entries.map((entry) => ({ ...entry, id: `prior-${entry.id}` }))
      pages()[0]!.answer({ entries, older: 480 })
      await new Promise(requestAnimationFrame)
      view.scrollTop = 800
    })
    await settle()
    expect(useThreadsStore.getState().replicas[SESSION]?.older).toBe(480)
    expect(pages()).toHaveLength(1)
  })

  it('shows a failed request only at the boundary and lets the reader retry once', async () => {
    const { view, scroll } = await mount()
    await scroll(650)
    expect(pages()).toHaveLength(1)
    await act(async () => pages()[0]!.fail(new Error('page unavailable')))
    await scroll(550)
    expect(view.querySelector('[title="page unavailable"]')).toBeNull()
    await scroll(0)
    expect(pages()).toHaveLength(1)
    const alerts = view.querySelectorAll('[role="alert"]')
    expect(alerts).toHaveLength(1)
    fireEvent.click(alerts[0]!.querySelector('button')!)
    expect(pages()).toHaveLength(2)
    await act(async () => pages()[1]!.answer({ entries: [], older: null }))
    expect(view.querySelector('[title="page unavailable"]')).toBeNull()
  })
})

describe('returning to a reading position from a kept page', () => {
  it('holds live history while reading, selecting, inspecting details or finding', async () => {
    leaveThread(SESSION, null)
    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2500 })
    const allows = () => canTrimHistory(SESSION, new Set(['tail-0']))
    viewport.scrollTop = 1800
    expect(allows()).toBe(false)
    viewport.scrollTop = 2000
    expect(allows()).toBe(true)

    const item = viewport.querySelector<HTMLElement>('[data-message-id="tail-0"]')!
    const details = document.createElement('details')
    item.append(details)
    details.open = true
    expect(allows()).toBe(false)
    details.remove()
    const selection = document.getSelection()!
    selection.selectAllChildren(item)
    expect(allows()).toBe(false)
    selection.removeAllRanges()
    expect(allows()).toBe(true)

    act(() => emitAppEvent({ kind: 'find-in-session' }))
    expect(allows()).toBe(false)
    guard.expectNoCrash('Holding the live history')
  })

  it('renders a saved background-ended notice on the desktop', () => {
    const page = snapshot()
    page.entries = [
      {
        kind: 'notice',
        id: 'bg',
        severity: 'info',
        title: 'Background work ended',
        backgroundEnded: true,
      },
    ]
    useThreadsStore.setState((state) => ({
      replicas: { [SESSION]: { ...state.replicas[SESSION]!, state: threadFromSnapshot(page) } },
    }))
    const view = render(<NoticeEntry sessionId={SESSION} entryId="bg" />)
    expect(view.container.textContent).toBe('Background work ended')
  })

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
    const retryable = cause === 'turn_failed' || cause === 'protocol_conversion_failed'
    if (retryable) {
      notice.retryTurnId = 'turn-1'
      const { byId, upsert } = useSessionsStore.getState()
      upsert({
        ...byId[SESSION]!,
        status: page.session.status,
        turnStartedAt: null,
        phase: null,
        supportsTargetedRetry: true,
        lastTurn: { reason: 'failed', endedAt: page.session.updatedAt },
      })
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
    if (retryable) {
      expect(enabledActions()).toContain('Retry')
      if (cause === 'protocol_conversion_failed') {
        expect(enabledActions()).toContain('Use another provider')
      }

      const { byId, upsert } = useSessionsStore.getState()
      const summary = byId[SESSION]!
      act(() => upsert({ ...summary, supportsTargetedRetry: undefined }))
      expect(enabledActions()).not.toContain('Retry')
      act(() => upsert({ ...summary, lastTurn: null }))
      expect(enabledActions()).not.toContain('Retry')
    }
    if (cause === 'agent_stopped' || cause === 'update_resume_blocked') {
      expect(enabledActions()).toContain('Resume')
    }
    guard.expectNoCrash('Saved error notice')
  })

  it('retries the current legacy failure once and keeps the draft without a receipt', async () => {
    const page = snapshot()
    page.entries = [
      page.entries[0]!,
      {
        kind: 'notice',
        id: 'failure',
        severity: 'error',
        title: 'The previous turn failed',
        cause: 'protocol_conversion_failed',
      },
    ]
    const { byId, upsert } = useSessionsStore.getState()
    upsert({
      ...byId[SESSION]!,
      status: 'ready',
      turnStartedAt: null,
      phase: null,
      supportsTargetedRetry: undefined,
      lastTurn: { reason: 'failed', endedAt: page.session.updatedAt },
    })
    const replica = useThreadsStore.getState().replicas[SESSION]!
    const install = (kept: boolean) =>
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            status: kept ? 'loading' : 'ready',
            kept: kept || undefined,
            state: threadFromSnapshot(page),
          },
        },
      })
    install(true)
    writeDraft(SESSION, 'Saved tail 0')
    const view = render(<NoticeEntry sessionId={SESSION} entryId="failure" />)
    const button = (label: string) =>
      Array.from(view.container.querySelectorAll('button')).find(
        (item) => !item.disabled && item.textContent?.trim() === label,
      )
    const calls = () => refreshes.filter((r) => r.method === 'sessions.retry')
    expect(button('Retry')).toBeUndefined()
    await expect(retrySession(SESSION)).resolves.toBe('skipped')
    act(() => install(false))
    await settle()
    const summary = useSessionsStore.getState().byId[SESSION]!
    const failure = { noticeId: 'failure', turnId: `legacy-${page.session.updatedAt}` }
    act(() => upsert({ ...summary, lastTurn: { reason: 'failed', endedAt: 6 } }))
    await expect(retrySession(SESSION, { failure })).resolves.toBe('skipped')
    expect(calls()).toHaveLength(0)
    act(() => upsert(summary))
    expect(button('Use another provider')).toBeDefined()
    const retry = button('Retry')
    expect(retry).toBeDefined()
    fireEvent.click(retry!)
    fireEvent.click(retry!)
    await settle()
    expect(calls()).toHaveLength(1)
    expect(calls()[0]!.params).toStrictEqual({ sessionId: SESSION })
    calls()[0]!.fail(new Error('Disconnected'))
    await settle()
    expect(button('Retry')).toBeDefined()
    fireEvent.click(button('Retry')!)
    await settle()
    expect(calls()).toHaveLength(2)
    calls()[1]!.answer(undefined)
    await settle()
    expect(button('Retry')).toBeUndefined()
    expect(readDraft(SESSION)).toBe('Saved tail 0')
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
    let scrollTop = 0
    const visibleItems = () =>
      Array.from(content.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && Boolean(child.dataset.messageId),
      )
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      get: () => Math.max(500, visibleItems().length * 40),
    })
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (top: number) => {
        scrollTop = Math.max(0, top)
      },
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
          const index = visibleItems().indexOf(this)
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
      viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight
      fireEvent.scroll(viewport)
      await settle()
      const target = content.querySelector<HTMLElement>('[data-message-id="m55"]')!
      expect(target).not.toBeNull()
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
        id: `m${index + 40}`,
        content: [{ type: 'text' as const, text: `Message ${index + 40}` }],
        at: index + 40,
      }))
      latest.older = 540
      await act(async () => {
        refreshes.find((request) => request.method === 'sessions.open')!.answer(latest)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })
      const replacement = content.querySelector<HTMLElement>('[data-message-id="m55"]')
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

    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const originalScrollTo: ((this: HTMLElement, options?: ScrollToOptions) => void) | undefined =
      HTMLElement.prototype.scrollTo
    const scrollTo = vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number,
    ) {
      if (typeof options === 'number') {
        this.scrollTop = y ?? 0
        return
      }
      if (options && typeof options.top === 'number') {
        this.scrollTop = options.top
        return
      }
      originalScrollTo?.call(this, options)
    })
    const layout = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const viewport = document.querySelector<HTMLElement>(
          '[data-kettu-region="thread"] [aria-label]',
        )
        const content = document.querySelector<HTMLElement>('.ks-thread__column')
        if (viewport && this === viewport) return new DOMRect(0, 0, 500, 500)
        if (viewport && content && this.parentElement === content && this.dataset.messageId) {
          const index = relativeMessageIndex(this.dataset.messageId)
          return new DOMRect(0, index * 40 - viewport.scrollTop, 300, 40)
        }
        return originalRect.call(this)
      })

    const guard = mountGuard()
    try {
      render(<SessionView sessionId={SESSION} />, guard.rootOptions)
      await settle()
      const viewport = document.querySelector<HTMLElement>(
        '[data-kettu-region="thread"] [aria-label]',
      )!
      const content = document.querySelector<HTMLElement>('.ks-thread__column')!
      Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
      Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 10_000 })

      const open = refreshes.find((request) => request.method === 'sessions.open')!
      const target = content.querySelector<HTMLElement>('[data-message-id="m30"]')!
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
      latest.older = 510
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
      scrollTo.mockRestore()
    }
  })

  it('keeps a pending reveal outside the kept page until the online snapshot arrives', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index + 100}`,
      content: [{ type: 'text' as const, text: `Message ${index + 100}` }],
      at: index + 100,
    }))
    kept.older = 100
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 100, kept: true },
      },
    }))
    revealMessage({ sessionId: SESSION, entryId: 'm30', pos: 30 })

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    expect(useRevealStore.getState().target?.entryId).toBe('m30')

    const open = refreshes.find((request) => request.method === 'sessions.open')!
    await act(async () => {
      open.answer(kept)
      await settle()
    })
    const olderRead = refreshes.findLast((request) => request.method === 'sessions.pageWindow')
    expect(olderRead).toBeDefined()
    await act(async () => {
      olderRead!.answer({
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
    expect(document.querySelector('[data-message-id="m30"]')).not.toBeNull()
    guard.expectNoCrash('Pending reveal while online snapshot is in flight')
  })

  it('keeps a pending reveal outside the kept page across an offline open until reconnect', async () => {
    const kept = snapshot()
    kept.entries = Array.from({ length: 60 }, (_, index) => ({
      kind: 'user' as const,
      id: `m${index + 100}`,
      content: [{ type: 'text' as const, text: `Message ${index + 100}` }],
      at: index + 100,
    }))
    kept.older = 100
    const existing = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [SESSION]: { ...existing, state: threadFromSnapshot(kept), older: 100, kept: true },
      },
    }))
    revealMessage({ sessionId: SESSION, entryId: 'm30', pos: 30 })

    const guard = mountGuard()
    render(<SessionView sessionId={SESSION} />, guard.rootOptions)
    await settle()
    const firstRead = refreshes.find((request) => request.method === 'sessions.open')!
    await act(async () => {
      firstRead.fail(Object.assign(new Error('offline'), { code: 'host_offline' }))
      await settle()
    })
    expect(useRevealStore.getState().target?.entryId).toBe('m30')

    act(() => rewatchAll())
    await settle()
    const reconnect = refreshes.findLast((request) => request.method === 'sessions.snapshot')!
    await act(async () => {
      reconnect.answer(kept)
      await settle()
    })
    const olderRead = refreshes.findLast((request) => request.method === 'sessions.pageWindow')
    expect(olderRead).toBeDefined()
    await act(async () => {
      olderRead!.answer({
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
    expect(document.querySelector('[data-message-id="m30"]')).not.toBeNull()
    guard.expectNoCrash('Pending reveal after offline reconnect')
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

  it('stays at the end after clicking jump to latest on a kept page before replacement', async () => {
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
      const open = refreshes.find((request) => request.method === 'sessions.open')!
      await scrollToMessageByEvents(viewport, content, 'm30')
      const jump = document.querySelector<HTMLButtonElement>('[data-jump]')!
      expect(jump).not.toBeNull()
      // Smooth scroll has not yet delivered a bottom scroll event when the snapshot arrives.
      fireEvent.click(jump)
      await settle()

      const latest = snapshot()
      latest.entries = Array.from({ length: 60 }, (_, index) => ({
        kind: 'user' as const,
        id: `m${index + 60}`,
        content: [{ type: 'text' as const, text: `Message ${index + 60}` }],
        at: index + 60,
      }))
      latest.older = 560
      height = 4_800
      await act(async () => {
        open.answer(latest)
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 450))
      })

      expect(refreshes.some((request) => request.method === 'sessions.pageWindow')).toBe(false)
      expect(viewport.scrollTop).toBe(height - viewport.clientHeight)
      expect(document.body.textContent).toContain('Message 119')
      guard.expectNoCrash('Following the end after clicking jump to latest')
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
      { kind: 'genui', id: 'genui-waiting', status: 'waiting' },
      { kind: 'genui', id: 'genui-error', status: 'error' },
      { kind: 'genui', id: 'genui-submitted', status: 'submitted' },
      { kind: 'genui', id: 'genui-dismissed', status: 'dismissed' },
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
      'genui-submitted',
      'genui-dismissed',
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
    // While the remote host is online and the snapshot is already in flight, steady buttons stay
    // un-dimmed and rely on pageIsKept() inside their click handlers.
    expect(stop!.disabled).toBe(false)
    expect(approval?.disabled).toBe(true)
    expect(model?.disabled).toBe(true)
    expect(option?.disabled).toBe(true)
    expect(document.querySelector('[data-kept-user-actions] .ui-mac__btn--edit')).toBeNull()
    expect(refreshes.some((request) => request.method === 'sessions.rewind')).toBe(false)
    const forks = Array.from(document.querySelectorAll<HTMLButtonElement>('.ui-mac__btn--fork'))
    const undo = document.querySelector<HTMLButtonElement>('button[data-changes-undo]')
    expect(forks.length).toBeGreaterThan(0)
    expect(forks.every((fork) => fork.getAttribute('aria-disabled') === null)).toBe(true)
    expect(undo).not.toBeNull()
    expect(undo!.disabled).toBe(false)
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
      'plugins.list',
      'sessions.sides',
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

  describe('file preview draft ownership', () => {
    afterEach(() => {
      act(resetPreviewChatStore)
    })

    function editor(
      kind: 'diff' | 'preview',
      options?: {
        draftKey?: string
        path?: string
        sessionId?: string
        lines?: [number, number] | null
      },
    ) {
      const onSent = vi.fn()
      const onClose = vi.fn()
      const sessionId = options?.sessionId ?? SESSION
      const draftKey = options?.draftKey ?? 'diff-draft'
      const path = options?.path ?? 'test.ts'
      let currentLines = options?.lines ?? null
      const renderBody = () => (
        <TooltipProvider>
          {kind === 'preview' ? (
            <PreviewFloatingChat
              panel="preview"
              sessionId={sessionId}
              paneRef={{ current: null }}
            />
          ) : (
            <DiffAskBar
              sessionId={sessionId}
              draftKey={draftKey}
              target={{
                path,
                lines: currentLines,
                side: 'mixed',
                commitRef: null,
                text: '',
                source: 'file',
              }}
              focusTick={1}
              maximized={false}
              onClose={onClose}
              onSent={onSent}
            />
          )}
        </TooltipProvider>
      )
      const view = render(renderBody())
      const input = () => view.container.querySelector('textarea')!
      const alert = () => view.container.querySelector<HTMLElement>('[role="alert"]')
      const sendButton = () =>
        view.container.querySelector<HTMLButtonElement>(
          '[data-preview-chat-send], [data-diff-ask-send]',
        )!
      const send = () => {
        fireEvent.click(sendButton())
      }
      const edit = (value: string) => fireEvent.change(input(), { target: { value } })
      const request = () => refreshes.findLast(({ method }) => method === 'sessions.queue')!
      const close = () => view.rerender(<></>)
      const open = () => view.rerender(renderBody())
      const reopen = () => {
        close()
        open()
      }
      const moveTo = (lines: [number, number] | null) => {
        currentLines = lines
        view.rerender(renderBody())
      }
      return {
        input,
        alert,
        sendButton,
        send,
        edit,
        request,
        close,
        open,
        reopen,
        moveTo,
        onClose,
        onSent,
      }
    }

    it.each(['New question', 'Continue'])(
      'keeps a reopened diff bar and its new draft "%s" after an older send succeeds',
      async (next) => {
        const bar = editor('diff')
        bar.edit('Continue')
        bar.send()
        const first = bar.request()
        bar.reopen()
        bar.edit('')
        bar.edit(next)
        await act(async () => first.answer({ itemId: null }))
        expect(bar.input().value).toBe(next)
        expect(bar.onSent).not.toHaveBeenCalled()
        bar.send()
        await act(async () => bar.request().answer({ itemId: null }))
        expect(bar.input().value).toBe('')
        expect(bar.onSent).toHaveBeenCalledTimes(1)
      },
    )

    it('keeps unsent identical text after a late preview receipt', async () => {
      const bar = editor('preview')
      bar.edit('Go on')
      bar.send()
      await act(async () => bar.request().fail({ code: 'timeout', message: 'Timed out' }))
      const receipt = refreshes.find(({ method }) => method === 'sessions.checkSend')!
      bar.edit('')
      bar.edit('Go on')
      await act(async () => receipt.answer({ sent: true }))
      expect(bar.input().value).toBe('Go on')
    })

    it.each(['preview', 'diff'] as const)(
      'distinguishes a retyped %s draft from a retry while a receipt is pending',
      async (kind) => {
        const bar = editor(kind)
        bar.edit('Continue')
        bar.send()
        const first = bar.request()
        await act(async () => first.fail({ code: 'timeout', message: 'Timed out' }))
        const receipt = refreshes.find(({ method }) => method === 'sessions.checkSend')!
        expect(bar.input().disabled).toBe(false)
        bar.edit('')
        bar.edit('Continue')
        bar.send()
        const second = bar.request()
        await act(async () => receipt.answer({ sent: true }))
        expect(bar.input().value).toBe('Continue')
        expect(second.params).not.toMatchObject({
          requestId: (first.params as { requestId: string }).requestId,
        })
        await act(async () => second.answer({ itemId: null }))
        expect(bar.input().value).toBe('')
      },
    )

    it.each(['preview', 'diff'] as const)(
      'reuses the request for an unchanged %s draft after reopening',
      async (kind) => {
        const bar = editor(kind)
        bar.edit('Unchanged')
        bar.send()
        const first = bar.request()
        await act(async () => first.fail({ code: 'timeout', message: 'Timed out' }))
        const receipt = refreshes.find(({ method }) => method === 'sessions.checkSend')!
        bar.reopen()
        bar.send()
        const retry = bar.request()
        expect(retry).not.toBe(first)
        expect(retry.params).toEqual(first.params)
        await act(async () => retry.answer({ itemId: null }))
        await act(async () => receipt.answer({ sent: true }))
        expect(bar.input().value).toBe('')
      },
    )

    it.each(['preview', 'diff'] as const)(
      'keeps the %s send button busy and sends once after reopening while in flight',
      async (kind) => {
        const bar = editor(kind)
        bar.edit('In flight')
        bar.send()
        const sends = () => refreshes.filter(({ method }) => method === 'sessions.queue')
        expect(sends()).toHaveLength(1)
        const first = bar.request()
        bar.reopen()
        const button = bar.sendButton()
        expect(button.disabled).toBe(true)
        expect(button.getAttribute('aria-busy')).toBe('true')
        fireEvent.click(button)
        expect(sends()).toHaveLength(1)
        await act(async () => first.answer({ itemId: null }))
        expect(bar.input().value).toBe('')
        expect(bar.sendButton().getAttribute('aria-busy')).not.toBe('true')
      },
    )

    it.each(['preview', 'diff'] as const)(
      'shows timeout and host errors on a reopened %s bar without leaking elsewhere',
      async (kind) => {
        const bar = editor(kind)
        bar.edit('Will time out')
        bar.send()
        const timedOutRequest = bar.request()
        bar.reopen()
        await act(async () => timedOutRequest.fail({ code: 'timeout', message: 'Timed out' }))
        const receipt = refreshes.findLast(({ method }) => method === 'sessions.checkSend')!
        expect(bar.alert()?.textContent).toMatch(/got no answer in time/i)

        if (kind === 'diff') {
          const otherFile = editor('diff', { draftKey: 'other-draft', path: 'other.ts' })
          expect(otherFile.alert()).toBeNull()
          const otherTarget = editor('diff', { draftKey: 'diff-draft', path: 'other.ts' })
          expect(otherTarget.alert()).toBeNull()
          otherFile.close()
          otherTarget.close()
        } else {
          const otherSession = editor('preview', { sessionId: 'other-session' })
          try {
            expect(otherSession.alert()).toBeNull()
          } finally {
            otherSession.close()
            forgetSession('other-session')
          }
        }

        await act(async () => receipt.answer({ sent: true }))
        expect(bar.alert()).toBeNull()
        expect(bar.input().value).toBe('')

        bar.edit('Will be refused')
        bar.send()
        const refusedRequest = bar.request()
        bar.reopen()
        await act(async () =>
          refusedRequest.fail({ code: 'busy', message: 'Host refused request' }),
        )
        expect(bar.alert()?.textContent).toBe('Host refused request')
        bar.edit('Edited after refusal')
        expect(bar.alert()).toBeNull()
      },
    )

    it('closes a reopened diff bar on in-flight success, not a later fresh open', async () => {
      const bar = editor('diff')
      bar.edit('Close after reopen')
      bar.send()
      const first = bar.request()
      bar.reopen()
      await act(async () => first.answer({ itemId: null }))
      expect(bar.input().value).toBe('')
      expect(bar.onSent).toHaveBeenCalledTimes(1)

      const closed = editor('diff', { draftKey: 'diff-draft-closed', path: 'closed.ts' })
      closed.edit('Closed before reply')
      closed.send()
      const second = closed.request()
      closed.close()
      await act(async () => second.answer({ itemId: null }))
      closed.open()
      expect(closed.input().value).toBe('')
      expect(closed.onSent).not.toHaveBeenCalled()
    })

    it.each(['sending a new question', 'switching sessions'])(
      'ignores a late preview stop failure after %s',
      async (action) => {
        const paneRef = { current: null }
        const chat = (sessionId: string) => (
          <TooltipProvider>
            <PreviewFloatingChat panel="preview" sessionId={sessionId} paneRef={paneRef} />
          </TooltipProvider>
        )
        const view = render(chat('waiting'))
        try {
          const stop = view.container.querySelector('[data-preview-chat-stop]')!
          fireEvent.click(stop)
          const cancel = refreshes.findLast(({ method }) => method === 'sessions.cancel')!
          if (action === 'sending a new question') {
            fireEvent.change(view.container.querySelector('textarea')!, {
              target: { value: 'Next question' },
            })
            fireEvent.click(view.container.querySelector('[data-preview-chat-send]')!)
            const send = refreshes.findLast(({ method }) => method === 'sessions.queue')!
            await act(async () => send.answer({ itemId: null }))
          } else {
            const panel = view.container.querySelector('[data-preview-floating-chat]')!
            view.rerender(chat('finished'))
            expect(view.container.querySelector('[data-preview-floating-chat]')).toBe(panel)
            expect(view.container.querySelector('[data-preview-chat-stop]')).toBeNull()
          }
          await act(async () => cancel.fail({ code: 'busy', message: 'Stop failed' }))
          expect(view.container.querySelector('[role="alert"]')).toBeNull()
        } finally {
          forgetSession('waiting')
          forgetSession('finished')
        }
      },
    )

    it('keeps another session stop error and draft when a retried preview receipt arrives on a reused floating chat', async () => {
      vi.useFakeTimers()
      const paneRef = { current: null }
      try {
        const view = render(
          <TooltipProvider>
            <PreviewFloatingChat panel="preview" sessionId="finished" paneRef={paneRef} />
          </TooltipProvider>,
        )
        const input = () => view.container.querySelector('textarea')!
        const alert = () => view.container.querySelector<HTMLElement>('[role="alert"]')
        const sendButton = () =>
          view.container.querySelector<HTMLButtonElement>('[data-preview-chat-send]')!
        const checks = () => refreshes.filter(({ method }) => method === 'sessions.checkSend')
        const sends = () => refreshes.filter(({ method }) => method === 'sessions.queue')

        act(() => {
          addPreviewChatContext('finished', {
            path: 'src/a.ts',
            name: 'a.ts',
            kind: 'file',
            lines: [1, 2],
            text: 'const a = 1',
          })
        })
        fireEvent.change(input(), { target: { value: 'Retry across session switch' } })
        fireEvent.click(sendButton())
        const first = sends().at(-1)!
        await act(async () => first.fail({ code: 'timeout', message: 'Timed out' }))

        expect(checks()).toHaveLength(1)
        await act(async () => checks()[0]!.answer({ sent: false }))
        for (const waitMs of LOCAL_CONFIRM_WAITS_MS.slice(1)) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(waitMs)
          })
          await act(async () => checks().at(-1)!.answer({ sent: false }))
        }
        expect(checks()).toHaveLength(LOCAL_CONFIRM_WAITS_MS.length)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000)
        })
        expect(checks()).toHaveLength(LOCAL_CONFIRM_WAITS_MS.length)

        fireEvent.click(sendButton())
        const second = sends().at(-1)!
        expect(second.params).toEqual(first.params)
        await act(async () => second.fail({ code: 'timeout', message: 'Timed out' }))
        expect(checks()).toHaveLength(LOCAL_CONFIRM_WAITS_MS.length + 1)

        view.rerender(
          <TooltipProvider>
            <PreviewFloatingChat panel="preview" sessionId="waiting" paneRef={paneRef} />
          </TooltipProvider>,
        )
        const stopButton = view.container.querySelector<HTMLButtonElement>(
          '[data-preview-chat-stop]',
        )!
        expect(stopButton).not.toBeNull()
        fireEvent.click(stopButton)
        const cancel = refreshes.findLast(({ method }) => method === 'sessions.cancel')!
        await act(async () => cancel.fail({ code: 'busy', message: 'Stop failed on B' }))
        expect(alert()?.textContent).toBe('Stop failed on B')

        act(() => setPreviewChatDraft('waiting', 'Keep B draft'))
        expect(input().value).toBe('Keep B draft')
        expect(alert()?.textContent).toBe('Stop failed on B')

        await act(async () => checks().at(-1)!.answer({ sent: true }))

        expect(usePreviewChatStore.getState().draftBySession['finished']).toBe('')
        expect(usePreviewChatStore.getState().contextsBySession['finished'] ?? []).toEqual([])
        expect(usePreviewChatStore.getState().errorBySession['finished']).toBeUndefined()
        expect(alert()?.textContent).toBe('Stop failed on B')
        expect(input().value).toBe('Keep B draft')
        expect(usePreviewChatStore.getState().draftBySession['waiting']).toBe('Keep B draft')
      } finally {
        vi.useRealTimers()
        forgetSession('finished')
        forgetSession('waiting')
      }
    })

    it('clears the original draft on a round-2 receipt after unmounting preview chat without touching closed page state', async () => {
      vi.useFakeTimers()
      const guard = mountGuard()
      const paneRef = { current: null }
      try {
        const view = render(
          <TooltipProvider>
            <PreviewFloatingChat panel="preview" sessionId="finished" paneRef={paneRef} />
          </TooltipProvider>,
          guard.rootOptions,
        )
        const input = () => view.container.querySelector('textarea')!
        const alert = () => view.container.querySelector<HTMLElement>('[role="alert"]')
        const sendButton = () =>
          view.container.querySelector<HTMLButtonElement>('[data-preview-chat-send]')!
        const checks = () => refreshes.filter(({ method }) => method === 'sessions.checkSend')
        const sends = () => refreshes.filter(({ method }) => method === 'sessions.queue')

        act(() => {
          addPreviewChatContext('finished', {
            path: 'src/a.ts',
            name: 'a.ts',
            kind: 'file',
            lines: [1, 2],
            text: 'const a = 1',
          })
        })
        fireEvent.change(input(), { target: { value: 'Settle after unmount' } })
        fireEvent.click(sendButton())
        await act(async () => sends().at(-1)!.fail({ code: 'timeout', message: 'Timed out' }))

        await act(async () => checks()[0]!.answer({ sent: false }))
        for (const waitMs of LOCAL_CONFIRM_WAITS_MS.slice(1)) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(waitMs)
          })
          await act(async () => checks().at(-1)!.answer({ sent: false }))
        }
        expect(checks()).toHaveLength(LOCAL_CONFIRM_WAITS_MS.length)

        fireEvent.click(sendButton())
        await act(async () => sends().at(-1)!.fail({ code: 'timeout', message: 'Timed out' }))
        expect(checks()).toHaveLength(LOCAL_CONFIRM_WAITS_MS.length + 1)
        expect(alert()?.textContent).toMatch(/got no answer in time/i)

        const modeBeforeUnmount = usePreviewChatStore.getState().modeByPanel['preview']
        view.unmount()

        await act(async () => checks().at(-1)!.answer({ sent: true }))
        expect(usePreviewChatStore.getState().modeByPanel['preview']).toBe(modeBeforeUnmount)
        expect(usePreviewChatStore.getState().draftBySession['finished']).toBe('')
        expect(usePreviewChatStore.getState().contextsBySession['finished'] ?? []).toEqual([])
        expect(usePreviewChatStore.getState().errorBySession['finished']).toBeUndefined()

        const reopened = render(
          <TooltipProvider>
            <PreviewFloatingChat panel="preview" sessionId="finished" paneRef={paneRef} />
          </TooltipProvider>,
          guard.rootOptions,
        )
        expect(reopened.container.querySelector('textarea')!.value).toBe('')
        expect(reopened.container.querySelectorAll('[data-preview-chat-chip]')).toHaveLength(0)
        expect(reopened.container.querySelector('[role="alert"]')).toBeNull()
        guard.expectNoCrash('Round-2 receipt after unmounting preview chat')
      } finally {
        vi.useRealTimers()
        forgetSession('finished')
      }
    })

    async function exhaustLocalReceiptRound() {
      const checks = () => refreshes.filter(({ method }) => method === 'sessions.checkSend')
      const start = checks().length
      expect(start).toBeGreaterThan(0)
      await act(async () => checks().at(-1)!.answer({ sent: false }))
      for (const waitMs of LOCAL_CONFIRM_WAITS_MS.slice(1)) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(waitMs)
        })
        await act(async () => checks().at(-1)!.answer({ sent: false }))
      }
      expect(checks()).toHaveLength(start - 1 + LOCAL_CONFIRM_WAITS_MS.length)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(checks()).toHaveLength(start - 1 + LOCAL_CONFIRM_WAITS_MS.length)
    }

    it.each(['receipt-first', 'refusal-first'] as const)(
      'keeps a later diff hunk question and refusal across %s when an earlier hunk round-2 receipt arrives',
      async (order) => {
        vi.useFakeTimers()
        try {
          const bar = editor('diff', {
            sessionId: 'finished',
            draftKey: 'same-file-diff',
            path: 'example.ts',
            lines: [10, 10],
          })
          const checks = () => refreshes.filter(({ method }) => method === 'sessions.checkSend')

          bar.edit('Explain this')
          bar.send()
          const line10First = bar.request()
          await act(async () => line10First.fail({ code: 'timeout', message: 'Timed out' }))
          await exhaustLocalReceiptRound()

          bar.send()
          const line10Retry = bar.request()
          expect(line10Retry.params).toEqual(line10First.params)
          await act(async () => line10Retry.fail({ code: 'timeout', message: 'Timed out' }))
          expect(checks()).toHaveLength(LOCAL_CONFIRM_WAITS_MS.length + 1)
          const line10Round2 = checks().at(-1)!

          bar.moveTo([40, 40])
          expect(bar.input().value).toBe('Explain this')
          bar.send()
          const line40 = bar.request()
          const line10Id = (line10First.params as { requestId: string }).requestId
          const line40Id = (line40.params as { requestId: string }).requestId
          expect(line40Id).not.toBe(line10Id)

          if (order === 'receipt-first') {
            await act(async () => line10Round2.answer({ sent: true }))
            await act(async () => line40.fail({ code: 'busy', message: 'Line 40 refused' }))
          } else {
            await act(async () => line40.fail({ code: 'busy', message: 'Line 40 refused' }))
            expect(bar.input().value).toBe('Explain this')
            expect(bar.alert()?.textContent).toBe('Line 40 refused')
            await act(async () => line10Round2.answer({ sent: true }))
          }

          expect(bar.input().value).toBe('Explain this')
          expect(bar.alert()?.textContent).toBe('Line 40 refused')
          expect(bar.sendButton().disabled).toBe(false)
          expect(bar.onSent).not.toHaveBeenCalled()
          expect(bar.onClose).not.toHaveBeenCalled()

          bar.send()
          const line40Retry = bar.request()
          await act(async () => line40Retry.answer({ itemId: null }))
          expect(bar.input().value).toBe('')
          expect(bar.alert()).toBeNull()
          expect(bar.onSent).toHaveBeenCalledTimes(1)
        } finally {
          vi.useRealTimers()
          forgetSession('finished')
        }
      },
    )

    it('settles an unchanged diff hunk on round-2 receipt after reopen and keeps edited drafts on another hunk', async () => {
      vi.useFakeTimers()
      try {
        const bar = editor('diff', {
          sessionId: 'finished',
          draftKey: 'same-hunk-settle',
          path: 'example.ts',
          lines: [10, 10],
        })
        const checks = () => refreshes.filter(({ method }) => method === 'sessions.checkSend')

        bar.edit('Explain this')
        bar.send()
        const first = bar.request()
        await act(async () => first.fail({ code: 'timeout', message: 'Timed out' }))
        await exhaustLocalReceiptRound()

        bar.reopen()
        bar.send()
        const retry = bar.request()
        expect(retry.params).toEqual(first.params)
        await act(async () => retry.fail({ code: 'timeout', message: 'Timed out' }))
        const round2 = checks().at(-1)!

        bar.close()
        await act(async () => round2.answer({ sent: true }))
        bar.open()
        expect(bar.input().value).toBe('')
        expect(bar.alert()).toBeNull()

        bar.edit('First hunk')
        bar.send()
        const older = bar.request()
        await act(async () => older.fail({ code: 'timeout', message: 'Timed out' }))
        await exhaustLocalReceiptRound()
        bar.send()
        const olderRetry = bar.request()
        expect(olderRetry.params).toEqual(older.params)
        await act(async () => olderRetry.fail({ code: 'timeout', message: 'Timed out' }))
        const olderRound2 = checks().at(-1)!

        bar.moveTo([40, 40])
        bar.edit('Edited on line 40')
        bar.send()
        const newer = bar.request()
        await act(async () => newer.fail({ code: 'busy', message: 'Line 40 failed' }))
        await act(async () => olderRound2.answer({ sent: true }))

        expect(bar.input().value).toBe('Edited on line 40')
        expect(bar.alert()?.textContent).toBe('Line 40 failed')
        expect(bar.sendButton().disabled).toBe(false)
      } finally {
        vi.useRealTimers()
        forgetSession('finished')
      }
    })

    it('reuses the same diff hunk request and prevents duplicate sends across close and reopen', async () => {
      vi.useFakeTimers()
      try {
        const bar = editor('diff', {
          sessionId: 'finished',
          draftKey: 'same-hunk-dedup',
          path: 'example.ts',
          lines: [10, 10],
        })
        const sends = () => refreshes.filter(({ method }) => method === 'sessions.queue')

        bar.edit('Ask once')
        bar.send()
        expect(sends()).toHaveLength(1)
        const first = bar.request()

        bar.reopen()
        expect(bar.sendButton().disabled).toBe(true)
        expect(bar.sendButton().getAttribute('aria-busy')).toBe('true')
        bar.send()
        expect(sends()).toHaveLength(1)

        await act(async () => first.fail({ code: 'timeout', message: 'Timed out' }))
        await exhaustLocalReceiptRound()

        bar.reopen()
        bar.send()
        expect(sends()).toHaveLength(2)
        const retry = bar.request()
        expect(retry.params).toEqual(first.params)

        bar.reopen()
        expect(bar.sendButton().disabled).toBe(true)
        bar.send()
        expect(sends()).toHaveLength(2)

        await act(async () => retry.answer({ itemId: null }))
        expect(bar.input().value).toBe('')
        expect(bar.onSent).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
        forgetSession('finished')
      }
    })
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
        <LegacySideChat sessionId={SESSION} />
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
    const firstRead = refreshes.find((request) => request.method === 'sessions.open')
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
    // Install the layout before the first alignment frame, while the return anchor is live.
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
        await new Promise<number>((resolve) => requestAnimationFrame(resolve))
      })
      expect(content.querySelector('[data-return-item]')?.getAttribute('data-message-id')).toBe(
        'm79',
      )
      expect(viewport.scrollTop).toBe(79 * 40 - 18)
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
    const firstRead = refreshes.find((request) => request.method === 'sessions.open')!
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
    const viewport = document.querySelector<HTMLElement>(
      '[data-kettu-region="thread"] [aria-label]',
    )!
    let scrollTop = 400
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2_400 })
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (top: number) => {
        scrollTop = top
      },
    })
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: ({ top }: { top: number }) => {
        viewport.scrollTop = top
      },
    })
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
    try {
      act(() => document.dispatchEvent(new Event('selectionchange')))
      await settle()
      const beforeTop = viewport.scrollTop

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
      expect(viewport.scrollTop).toBe(beforeTop)
      expect(viewport.scrollTop).not.toBe(viewport.scrollHeight - viewport.clientHeight)
      guard.expectNoCrash('Keeping a reader selection')
    } finally {
      getSelection.mockRestore()
    }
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

  it('holds blocking genui actions until the host snapshot arrives', async () => {
    const genuiEntry: ThreadEntry = {
      kind: 'genui',
      id: 'genui-waiting',
      format: 1,
      mode: 'spec',
      interaction: 'blocking',
      status: 'waiting',
      title: 'Confirm deployment',
      spec: {
        body: [{ type: 'text', content: 'Deploy build 42?' }],
        footer: {
          actions: [{ type: 'button', actionId: 'deploy', label: 'Deploy now' }],
        },
      },
      initialState: { target: 'prod' },
      state: { target: 'prod' },
      fallbackMarkdown: 'Deploy build 42?',
      after: null,
      at: 1,
    }
    const page = snapshot()
    page.entries = [genuiEntry]
    const install = (kept: boolean) => {
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(page),
            status: kept ? 'loading' : 'ready',
            kept: kept || undefined,
          },
        },
      })
    }
    install(true)

    const guard = mountGuard()
    const view = render(
      <GenUiEntry sessionId={SESSION} entryId="genui-waiting" />,
      guard.rootOptions,
    )
    await settle()

    const submit = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.includes('Deploy now'),
    )
    const dismiss = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Dismiss',
    )
    expect(submit).toBeDefined()
    expect(dismiss).toBeDefined()

    fireEvent.click(submit!)
    fireEvent.click(dismiss!)
    await settle()
    expect(
      refreshes.filter((r) =>
        ['genui.submit', 'genui.dismiss', 'genui.saveState', 'genui.promote'].includes(r.method),
      ),
    ).toHaveLength(0)

    await act(async () => {
      install(false)
      await settle()
    })
    fireEvent.click(submit!)
    await settle()
    expect(refreshes.map((r) => r.method)).toContain('genui.submit')
    guard.expectNoCrash('Blocking GenUI actions on kept page')
  })

  it('holds answered decision undo and shortcut until the host snapshot arrives', async () => {
    const decision: DecisionEntry = {
      kind: 'decision',
      id: 'dec-answered',
      format: 1,
      version: 1,
      title: 'Pick color',
      context: 'Choose primary theme color',
      options: [
        {
          id: 'blue',
          label: 'Blue',
          summary: 'Calm blue',
          then: 'Use blue',
          preview: { kind: 'image', blob: 'blue-blob', mimeType: 'image/png', pngBlob: null },
        },
        {
          id: 'green',
          label: 'Green',
          summary: 'Fresh green',
          then: 'Use green',
          preview: { kind: 'image', blob: 'green-blob', mimeType: 'image/png', pngBlob: null },
        },
      ],
      compare: 'side',
      blocking: false,
      status: 'answered',
      answer: { kind: 'pick', optionId: 'blue', answeredAt: 10 },
      fallbackMarkdown: 'Picked Blue',
      after: null,
      at: 5,
    }
    const page = snapshot()
    page.entries = [decision]
    const install = (kept: boolean) => {
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(page),
            status: kept ? 'loading' : 'ready',
            kept: kept || undefined,
          },
        },
      })
    }
    install(true)

    const guard = mountGuard()
    const view = render(
      <DecisionThreadCard sessionId={SESSION} entryId={decision.id} agentName="Claude" />,
      guard.rootOptions,
    )
    await settle()

    const inlineUndo = view.container.querySelector<HTMLButtonElement>(
      '.ks-dec-settled__row button.ks-dec__btn',
    )
    expect(inlineUndo).not.toBeNull()
    expect(inlineUndo!.disabled).toBe(true)
    fireEvent.click(inlineUndo!)
    await settle()
    expect(refreshes.filter((r) => r.method === 'decisions.undo')).toHaveLength(0)

    const toggle = view.container.querySelector<HTMLButtonElement>('.ks-dec-settled__toggle')!
    fireEvent.click(toggle)
    await settle()

    const fullUndo = view.container.querySelector<HTMLButtonElement>(
      '.ks-dec-settled__detail button.ks-dec__btn',
    )
    expect(fullUndo).not.toBeNull()
    expect(fullUndo!.disabled).toBe(true)
    fireEvent.click(fullUndo!)
    const fullCard = view.container.querySelector<HTMLElement>('.ks-dec-settled__detail .ks-dec')!
    fullCard.tabIndex = -1
    fullCard.focus()
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await settle()
    expect(refreshes.filter((r) => r.method === 'decisions.undo')).toHaveLength(0)

    await act(async () => {
      install(false)
      await settle()
    })
    expect(inlineUndo!.disabled).toBe(false)
    expect(fullUndo!.disabled).toBe(false)

    fullCard.focus()
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await settle()
    expect(refreshes.filter((r) => r.method === 'decisions.undo')).toHaveLength(1)
    refreshes.findLast((r) => r.method === 'decisions.undo')!.answer(undefined)
    await settle()

    fireEvent.click(inlineUndo!)
    await settle()
    expect(refreshes.filter((r) => r.method === 'decisions.undo')).toHaveLength(2)
    guard.expectNoCrash('Answered decision undo on kept page')
  })

  it('holds personal bot routing ticket and handoff actions until the host snapshot arrives', async () => {
    const mkReq = (id: string, extra: Partial<BotRequest>): BotRequest => ({
      id,
      botId: 'bot-ops',
      title: 'Check deploy',
      prompt: 'Check deploy',
      source: { kind: 'handoff', handoffId: 'ho-2' },
      targetHostId: 'studio',
      targetHostName: 'Studio',
      targetPlatform: 'darwin',
      projectPath: '/work/books',
      projectName: 'books',
      agentId: 'claude-code',
      model: null,
      scope: { level: 'edit', web: true },
      worktree: false,
      branch: null,
      sessionId: null,
      status: 'running',
      summary: null,
      error: null,
      dedupKey: null,
      createdAt: 1_000,
      updatedAt: 5_000,
      startedAt: 1_500,
      endedAt: null,
      archivedAt: null,
      ...extra,
    })

    const ho1: BotHandoffView = {
      id: 'ho-1',
      fromBotId: 'bot-me',
      toBotId: 'bot-ops',
      fromSessionId: SESSION,
      title: 'Check deploy',
      status: 'completed',
      chain: ['bot-me', 'bot-ops'],
      createdAt: 1_000,
      endedAt: 2_000,
    }
    const ho2: BotHandoffView = {
      id: 'ho-2',
      fromBotId: 'bot-me',
      toBotId: 'bot-ops',
      fromSessionId: SESSION,
      title: 'Check deploy',
      status: 'running',
      chain: ['bot-me', 'bot-ops'],
      createdAt: 3_000,
      endedAt: null,
    }
    const botMe = {
      id: 'bot-me',
      name: 'Assistant',
      mainSessionId: SESSION,
      createdAt: 1_000,
      handoffs: [ho1, ho2],
      grants: [],
    } as unknown as BotView
    const botOps = {
      id: 'bot-ops',
      name: 'Ops',
      mainSessionId: 's-ops',
      createdAt: 1_000,
      handoffs: [],
      grants: [],
    } as unknown as BotView
    const botQa = {
      id: 'bot-qa',
      name: 'QA',
      mainSessionId: 's-qa',
      createdAt: 1_000,
      handoffs: [],
      grants: [],
    } as unknown as BotView

    const reqLiveHandoff = mkReq('req-ho-2', {
      status: 'waiting_host',
      source: { kind: 'handoff', handoffId: 'ho-2' },
    })
    const reqWorkFailed = mkReq('req-work-fail', {
      botId: 'bot-me',
      source: { kind: 'main' },
      status: 'failed',
      error: 'Host crashed',
      endedAt: 5_000,
    })

    useBotsStore.setState({
      byId: { 'bot-me': botMe, 'bot-ops': botOps, 'bot-qa': botQa },
      homes: { 'bot-me': null, 'bot-ops': null, 'bot-qa': null },
      requestsById: { 'req-ho-2': reqLiveHandoff, 'req-work-fail': reqWorkFailed },
      personalBotByHost: { '': 'bot-me' },
      targetsHome: null,
      targets: [
        {
          hostId: null,
          hostName: 'This Mac',
          platform: 'darwin',
          online: true,
          projects: [{ path: '/work/books', name: 'books' }],
        } as never,
      ],
    })
    useHostsStore.setState((s) => ({
      ...s,
      status: {
        ...s.status!,
        self: { ...s.status!.self, features: ['personal-agent-v1'] },
      },
    }))

    // Kept page only holds the older handoff entry (without an explicit handoffId), so
    // pairHandoffEntriesWithLedger tail-aligns it onto live ho-2 (the newer running job!).
    const handoffEntry: BotHandoffEntry & { title: string } = {
      kind: 'bot_handoff',
      id: 'handoff-entry-1',
      botId: 'bot-ops',
      botName: 'Ops',
      botHandle: 'ops',
      botSessionId: null,
      prompt: 'Check deploy',
      title: 'Check deploy',
      status: 'sent',
      summary: null,
      after: null,
    }
    const failedJob: BotReceiptJob = {
      requestId: 'req-work-fail',
      title: 'Check deploy',
      agentId: 'claude-code',
      targetHostId: 'studio',
      targetHostName: 'Studio',
      projectPath: '/work/books',
      projectName: 'books',
      branch: null,
      sessionId: null,
      status: 'failed',
    }
    const page = snapshot()
    page.entries = [handoffEntry]
    const install = (kept: boolean) => {
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(page),
            status: kept ? 'loading' : 'ready',
            kept: kept || undefined,
          },
        },
      })
    }
    install(true)

    const guard = mountGuard()
    const view = render(
      <>
        <PersonalHandoffTicket originBotId="bot-me" sessionId={SESSION} entry={handoffEntry} />
        <PersonalWorkTicket botId="bot-me" sessionId={SESSION} job={failedJob} />
        <HandoffResultCard
          sessionId={SESSION}
          handoff={{
            id: 'ho-1',
            botId: 'bot-ops',
            name: 'Ops',
            title: 'Check deploy',
            status: 'failed',
            result: 'Something failed',
            tookMs: 0,
          }}
        />
      </>,
      guard.rootOptions,
    )
    await settle()

    const findButtons = (label: RegExp) =>
      Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).filter((btn) =>
        label.test(btn.textContent?.trim() ?? ''),
      )
    const reassignButtons = Array.from(
      view.container.querySelectorAll<HTMLButtonElement>('[data-personal-reassign]'),
    )
    const switchBtn = findButtons(/Run on this computer/i)[0]
    const cancelBtn = findButtons(/^Cancel$/i)[0]
    const retryBtn = findButtons(/Try again/i)[0]

    expect(reassignButtons.length).toBeGreaterThanOrEqual(3)
    expect(reassignButtons.every((btn) => btn.disabled)).toBe(true)
    expect(switchBtn).toBeDefined()
    expect(switchBtn!.disabled).toBe(true)
    expect(cancelBtn).toBeDefined()
    expect(cancelBtn!.disabled).toBe(true)
    expect(retryBtn).toBeDefined()
    expect(retryBtn!.disabled).toBe(true)

    fireEvent.click(switchBtn!)
    fireEvent.click(cancelBtn!)
    fireEvent.click(retryBtn!)
    reassignButtons.forEach((btn) => fireEvent.click(btn))
    await settle()
    expect(
      refreshes.filter((r) =>
        ['bots.cancelRequest', 'bots.reassign', 'bots.retryPending', 'bots.moveRequest'].includes(
          r.method,
        ),
      ),
    ).toHaveLength(0)

    await act(async () => {
      install(false)
      await settle()
    })
    expect(reassignButtons.every((btn) => !btn.disabled)).toBe(true)
    expect(switchBtn!.disabled).toBe(false)
    expect(cancelBtn!.disabled).toBe(false)
    expect(retryBtn!.disabled).toBe(false)

    fireEvent.click(retryBtn!)
    await settle()
    expect(refreshes.map((r) => r.method)).toContain('bots.retryPending')
    refreshes.findLast((r) => r.method === 'bots.retryPending')!.answer(reqWorkFailed)
    await settle()

    fireEvent.click(switchBtn!)
    await settle()
    expect(refreshes.map((r) => r.method)).toContain('bots.moveRequest')
    refreshes.findLast((r) => r.method === 'bots.moveRequest')!.answer(reqLiveHandoff)
    await settle()

    fireEvent.click(cancelBtn!)
    await settle()
    expect(refreshes.map((r) => r.method)).toContain('bots.cancelRequest')
    guard.expectNoCrash('Personal bot routing tickets on kept page')
  })

  it('holds side-chat old entry retry until the host snapshot arrives', async () => {
    const kept = snapshot()
    kept.session = {
      ...kept.session,
      status: 'ready',
      sideChat: {
        route: 'fork',
        answerAgent: null,
        entries: [
          {
            id: 'side-failed',
            question: 'Retry failed question',
            quote: null,
            agentId: 'claude-code',
            route: 'fork',
            status: 'failed',
            answer: '',
            steps: [],
            saw: null,
            error: 'Timed out',
            askedAt: 1,
            answeredAt: 2,
          },
          {
            id: 'side-stopped',
            question: 'Retry stopped question',
            quote: null,
            agentId: 'claude-code',
            route: 'fork',
            status: 'stopped',
            answer: 'Partial',
            steps: [],
            saw: null,
            error: null,
            askedAt: 3,
            answeredAt: 4,
          },
        ],
        queue: [],
        canSteer: false,
      },
    }
    const install = (isKept: boolean) => {
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            state: threadFromSnapshot(kept),
            status: isKept ? 'loading' : 'ready',
            kept: isKept || undefined,
          },
        },
      })
    }
    install(true)

    const guard = mountGuard()
    const view = render(
      <TooltipProvider>
        <LegacySideChat sessionId={SESSION} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const retries = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).filter(
      (btn) => btn.textContent?.trim() === 'Retry',
    )
    expect(retries).toHaveLength(2)
    expect(retries.every((btn) => btn.disabled)).toBe(true)
    retries.forEach((btn) => fireEvent.click(btn))
    await settle()
    expect(refreshes.filter((r) => r.method === 'sessions.sideAsk')).toHaveLength(0)

    await act(async () => {
      install(false)
      await settle()
    })
    expect(retries.every((btn) => !btn.disabled)).toBe(true)
    fireEvent.click(retries[0]!)
    await settle()
    expect(refreshes.filter((r) => r.method === 'sessions.sideAsk')).toHaveLength(1)
    guard.expectNoCrash('Side-chat entry retry on kept page')
  })

  it('holds worktree setup actions until the host snapshot arrives', async () => {
    const setupWorktree: SessionWorktree = {
      path: '/Users/me/code/app-wt',
      branch: 'feat/test',
      base: 'main',
      baseOid: '0000000000000000000000000000000000000000',
      state: 'setup',
    }
    const failedWorktree: SessionWorktree = {
      path: '/Users/me/code/app-wt',
      branch: 'feat/test',
      base: 'main',
      baseOid: '0000000000000000000000000000000000000000',
      state: 'setup-failed',
      failure: { stage: 'setup', exitCode: 1, message: 'pnpm install failed' },
    }
    useSessionsStore.getState().upsert({
      ...useSessionsStore.getState().byId[SESSION]!,
      worktree: failedWorktree,
    })

    const install = (kept: boolean) => {
      const replica = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState({
        replicas: {
          [SESSION]: {
            ...replica,
            status: kept ? 'loading' : 'ready',
            kept: kept || undefined,
          },
        },
      })
    }
    install(true)

    const guard = mountGuard()
    const view = render(
      <>
        <div data-wt-setup="">
          <WorktreeState sessionId={SESSION} worktree={setupWorktree} />
        </div>
        <div data-wt-failed="">
          <TrayStateContext value={{ open: true, onOpenChange: () => {} }}>
            <WorktreeState sessionId={SESSION} worktree={failedWorktree} />
          </TrayStateContext>
        </div>
      </>,
      guard.rootOptions,
    )
    await settle()

    // Expand details on setup-failed row so the Remove worktree button is mounted.
    const failedRoot = view.container.querySelector<HTMLElement>('[data-wt-failed]')!
    const detailsToggle = failedRoot.querySelector<HTMLButtonElement>('[aria-expanded]')
    if (detailsToggle) {
      fireEvent.click(detailsToggle)
      await settle()
    }

    const setupSkip = Array.from(
      view.container.querySelectorAll<HTMLButtonElement>('[data-wt-setup] button'),
    ).find((btn) => /Skip/i.test(btn.textContent ?? ''))
    const failedButtons = Array.from(
      view.container.querySelectorAll<HTMLButtonElement>('[data-wt-failed] button'),
    )
    const failedSkip = failedButtons.find((btn) => /Skip/i.test(btn.textContent ?? ''))
    const failedRetry = failedButtons.find((btn) => btn.textContent?.trim() === 'Retry')
    const removeBtn = failedButtons.find((btn) => /Remove worktree/i.test(btn.textContent ?? ''))

    expect(setupSkip).toBeDefined()
    expect(failedSkip).toBeDefined()
    expect(failedRetry).toBeDefined()
    expect(removeBtn).toBeDefined()

    expect(setupSkip!.disabled).toBe(true)
    expect(failedSkip!.disabled).toBe(true)
    expect(failedRetry!.disabled).toBe(true)
    expect(removeBtn!.disabled).toBe(true)

    fireEvent.click(setupSkip!)
    fireEvent.click(failedSkip!)
    fireEvent.click(failedRetry!)
    fireEvent.click(removeBtn!)
    await settle()
    expect(
      refreshes.filter((r) => ['worktrees.skipSetup', 'worktrees.retrySetup'].includes(r.method)),
    ).toHaveLength(0)
    expect(useWorktreeRemoval.getState().question).toBeNull()

    await act(async () => {
      install(false)
      await settle()
    })
    expect(setupSkip!.disabled).toBe(false)
    expect(failedSkip!.disabled).toBe(false)
    expect(failedRetry!.disabled).toBe(false)
    expect(removeBtn!.disabled).toBe(false)

    fireEvent.click(setupSkip!)
    fireEvent.click(removeBtn!)
    fireEvent.click(failedRetry!)
    await settle()
    expect(refreshes.map((r) => r.method)).toContain('worktrees.skipSetup')
    expect(refreshes.map((r) => r.method)).toContain('worktrees.retrySetup')
    expect(useWorktreeRemoval.getState().question).not.toBeNull()
    closeRemoval()
    guard.expectNoCrash('Worktree setup actions on kept page')
  })

  it('keeps steady controls un-dimmed while an online kept page loads and dims them when offline or failed', async () => {
    const reply: ThreadEntry = {
      kind: 'agent',
      id: 'steady-reply',
      markdown: 'Reply body',
      attachments: [],
      streaming: false,
    }
    const change = {
      kind: 'tool',
      id: 'steady-change',
      title: 'Edit file',
      toolKind: 'edit',
      status: 'completed',
      content: [
        {
          type: 'diff',
          path: 'file.ts',
          oldText: '',
          newText: '',
          hunks: [{ oldStart: 1, newStart: 1, oldText: 'a', newText: 'b' }],
        },
      ],
      locations: [],
      permission: null,
      permissionResult: null,
    } as const

    const page = snapshot()
    page.session = { ...page.session, status: 'running', turnStartedAt: 1 }
    page.entries = [...page.entries, reply]
    const editPage = snapshot()
    editPage.session = { ...editPage.session, id: EDITING_SESSION, status: 'ready' }
    editPage.entries = [change as unknown as ThreadEntry]

    useSessionsStore.getState().upsert({
      ...useSessionsStore.getState().byId[SESSION]!,
      status: 'running',
    })
    useSessionsStore.getState().upsert({
      ...useSessionsStore.getState().byId[SESSION]!,
      id: EDITING_SESSION,
      status: 'ready',
    })
    learnSessionHosts('studio', [SESSION, EDITING_SESSION])

    const setKeptState = (status: 'loading' | 'error' | 'ready', kept: boolean) => {
      const prev = useThreadsStore.getState().replicas[SESSION]!
      useThreadsStore.setState((current) => ({
        replicas: {
          ...current.replicas,
          [SESSION]: {
            ...prev,
            state: threadFromSnapshot(page),
            status,
            kept: kept || undefined,
          },
          [EDITING_SESSION]: {
            ...prev,
            state: threadFromSnapshot(editPage),
            status,
            kept: kept || undefined,
          },
        },
      }))
    }
    setKeptState('loading', true)

    const summary = useSessionsStore.getState().byId[SESSION]!
    const guard = mountGuard()
    const view = render(
      <TooltipProvider>
        <SessionHeader summary={summary} session={page.session} />
        <Composer
          sessionId={SESSION}
          agentName="Claude"
          trayAgentId="claude-code"
          trayHostId="studio"
        />
        <ReplyFooter
          replyKey="steady-reply"
          sessionId={SESSION}
          projectPath="/Users/me/code/app"
          agentIds={['steady-reply']}
          toolIds={[]}
          endId={null}
          latest
        />
        <ChangesCard
          sessionId={EDITING_SESSION}
          projectPath="/Users/me/code/app"
          toolIds={['steady-change']}
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const titleBtn = view.container.querySelector<HTMLButtonElement>(
      'button[title*="Session running"]',
    )
    const stop = view.container.querySelector<HTMLButtonElement>('button[data-stop]')
    const fork = view.container.querySelector<HTMLButtonElement>('.ui-mac__btn--fork')
    const undo = view.container.querySelector<HTMLButtonElement>('button[data-changes-undo]')
    expect(titleBtn).not.toBeNull()
    expect(stop).not.toBeNull()
    expect(fork).not.toBeNull()
    expect(undo).not.toBeNull()

    // 1. Online + loading: title stays un-disabled (still draggable) and steady buttons stay un-dimmed.
    expect(titleBtn!.disabled).toBe(false)
    expect(stop!.disabled).toBe(false)
    expect(fork!.getAttribute('aria-disabled')).toBeNull()
    expect(undo!.disabled).toBe(false)

    // Clicks are still blocked by pageIsKept() in callbacks.
    fireEvent.click(titleBtn!)
    fireEvent.click(stop!)
    fireEvent.click(fork!)
    fireEvent.click(undo!)
    await settle()
    expect(view.container.querySelector('input[aria-label]')).toBeNull()
    expect(
      refreshes.filter((r) => ['sessions.cancel', 'sessions.fork'].includes(r.method)),
    ).toHaveLength(0)
    expect(document.querySelector('[role="dialog"]:not([inert]), [role="alertdialog"]')).toBeNull()

    // 2. Refresh failed while kept: steady buttons dim.
    await act(async () => {
      setKeptState('error', true)
      await settle()
    })
    expect(stop!.disabled).toBe(true)
    expect(fork!.getAttribute('aria-disabled')).toBe('true')
    expect(undo!.disabled).toBe(true)

    // 3. Host goes offline while kept (even if loading): steady buttons dim.
    await act(async () => {
      setKeptState('loading', true)
      useHostsStore.setState((s) => ({
        ...s,
        status: {
          ...s.status!,
          hosts: (s.status!.hosts ?? []).map((h) =>
            h.id === 'studio' ? { ...h, connection: { state: 'offline' as const } } : h,
          ),
        },
      }))
      await settle()
    })
    expect(stop!.disabled).toBe(true)
    expect(fork!.getAttribute('aria-disabled')).toBe('true')
    expect(undo!.disabled).toBe(true)

    // 4. Host back online and snapshot arrives: everything works immediately.
    await act(async () => {
      useHostsStore.setState((s) => ({
        ...s,
        status: {
          ...s.status!,
          hosts: (s.status!.hosts ?? []).map((h) =>
            h.id === 'studio'
              ? { ...h, connection: { state: 'online' as const, peer: true as const } }
              : h,
          ),
        },
      }))
      setKeptState('ready', false)
      await settle()
    })
    expect(stop!.disabled).toBe(false)
    expect(fork!.getAttribute('aria-disabled')).toBeNull()
    expect(undo!.disabled).toBe(false)

    fireEvent.click(titleBtn!)
    await settle()
    expect(view.container.querySelector('input')).not.toBeNull()
    fireEvent.click(stop!)
    fireEvent.click(fork!)
    fireEvent.click(undo!)
    await settle()
    expect(refreshes.map((r) => r.method)).toContain('sessions.cancel')
    expect(refreshes.map((r) => r.method)).toContain('sessions.fork')
    expect(
      document.querySelector('[role="dialog"]:not([inert]), [role="alertdialog"]'),
    ).not.toBeNull()
    guard.expectNoCrash('Steady controls online vs offline on kept page')
  })

  it('does not render report a problem on a kept failed notice that has no retryable content', async () => {
    const page = snapshot()
    page.session = { ...page.session, status: 'running', turnStartedAt: 1 }
    const notice: ThreadEntry = {
      kind: 'notice',
      id: 'failure',
      severity: 'error',
      cause: 'turn_failed',
      title: 'The previous turn failed',
      description: 'The provider could not finish the request',
      after: null,
    }
    page.entries = [page.entries[0]!, notice]
    const replica = useThreadsStore.getState().replicas[SESSION]!
    useThreadsStore.setState({
      replicas: {
        [SESSION]: {
          ...replica,
          state: threadFromSnapshot(page),
          status: 'loading',
          kept: true,
        },
      },
    })

    const guard = mountGuard()
    const view = render(<NoticeEntry sessionId={SESSION} entryId="failure" />, guard.rootOptions)
    await settle()
    expect(view.container.textContent).toContain(notice.title)
    expect(view.container.textContent).toContain(notice.description)
    const labels = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button')).map(
      (btn) => btn.textContent?.trim(),
    )
    expect(labels).not.toContain('Report a problem')
    expect(labels).not.toContain('Retry')
    guard.expectNoCrash('Kept failed notice without retryable content')
  })
})

describe('MCP notice action button', () => {
  const makeServer = (id: string, name = 'context7'): MarketServer => ({
    id,
    name,
    title: name,
    source: 'manual',
    version: null,
    spec: { type: 'stdio', command: 'npx', args: ['-y', name], env: [] },
    agents: 'all',
    on: true,
  })

  function mountNotice(sessionId: string, entry: Extract<ThreadEntry, { kind: 'notice' }>) {
    const page = snapshot()
    page.session = { ...page.session, id: sessionId }
    page.entries = [page.entries[0]!, entry]
    useThreadsStore.setState((current) => ({
      replicas: {
        ...current.replicas,
        [sessionId]: {
          state: threadFromSnapshot(page),
          seq: 5,
          status: 'ready' as const,
          error: null,
          older: 0,
          loadingOlder: false,
          olderFailure: null,
          gap: null,
          plan: null,
          writingStalled: false,
        },
      },
    }))
    const guard = mountGuard()
    const view = render(<NoticeEntry sessionId={sessionId} entryId={entry.id} />, guard.rootOptions)
    return { guard, view }
  }

  afterEach(() => {
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS, loaded: true, error: null })
    useViewStore.setState({
      main: { kind: 'launch' },
      lastMarketplaceView: null,
      hostFilter: null,
    })
  })

  it('shows the right label per why, falls back to Open server for unknown why, and renders no button without mcpServer', async () => {
    const server = makeServer('manual:context7')
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: [server] },
      },
      loaded: true,
      error: null,
    })

    const cases: { why: string; en: string; zh: string }[] = [
      { why: 'held', en: 'Review changes', zh: '查看改动' },
      { why: 'key', en: 'Fill in', zh: '去填写' },
      { why: 'sign-in', en: 'Sign in', zh: '去登录' },
      { why: 'failed', en: 'Open server', zh: '打开服务器' },
      { why: 'future-reason', en: 'Open server', zh: '打开服务器' },
    ]

    for (const item of cases) {
      applyLanguage('en')
      const { guard, view } = mountNotice(SESSION, {
        kind: 'notice',
        id: `mcp-${item.why}`,
        severity: 'warning',
        title: 'context7 needs attention',
        description: 'Open the server page in the Marketplace.',
        mcpServer: {
          id: server.id,
          why: item.why as 'held' | 'key' | 'sign-in' | 'failed',
        },
      })
      await settle()
      expect(view.getByRole('button', { name: item.en })).toBeTruthy()
      await act(async () => {
        applyLanguage('zh-CN')
        await settle()
      })
      expect(view.getByRole('button', { name: item.zh })).toBeTruthy()
      guard.expectNoCrash(`MCP notice label for ${item.why}`)
      view.unmount()
    }

    applyLanguage('en')
    const { guard, view } = mountNotice(SESSION, {
      kind: 'notice',
      id: 'mcp-old',
      severity: 'warning',
      title: 'context7 has 2 tools held back',
      description: 'Older host without mcpServer field.',
    })
    await settle()
    expect(view.queryByRole('button')).toBeNull()
    guard.expectNoCrash('Older MCP notice without mcpServer')
  })

  it('opens the matching Marketplace page on this computer with explicit hostId null even when sidebar filters another host, without calling acceptMcpTools', async () => {
    const manual = makeServer('manual:context7')
    const community = makeServer('kettu:abcdefgh23', 'ctx-community')
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: [manual, community] },
      },
      loaded: true,
      error: null,
    })
    useViewStore.setState({ hostFilter: 'studio' })

    const { guard, view } = mountNotice(SESSION, {
      kind: 'notice',
      id: 'mcp-local-held',
      severity: 'warning',
      title: 'context7 has 2 tools held back',
      description: 'Review and accept the changes.',
      mcpServer: { id: manual.id, why: 'held' },
    })
    await settle()

    fireEvent.click(view.getByRole('button', { name: 'Review changes' }))
    await settle()

    expect(useViewStore.getState().main).toEqual({
      kind: 'marketplace',
      item: 'mcp:manual:context7',
      tab: 'installed',
      subtab: 'all',
      hostId: null,
      from: { kind: 'session', sessionId: SESSION, projectPath: '/Users/me/code/app' },
    })
    expect(refreshes.map((r) => r.method)).not.toContain('market.acceptMcpTools')
    guard.expectNoCrash('Local MCP notice click')
    view.unmount()

    const { guard: g2, view: v2 } = mountNotice(SESSION, {
      kind: 'notice',
      id: 'mcp-community-key',
      severity: 'warning',
      title: 'ctx-community needs a key',
      description: 'Fill it in on the server page.',
      mcpServer: { id: community.id, why: 'key' },
    })
    await settle()
    fireEvent.click(v2.getByRole('button', { name: 'Fill in' }))
    await settle()
    expect(useViewStore.getState().main).toEqual({
      kind: 'marketplace',
      item: 'community:abcdefgh23',
      tab: 'installed',
      subtab: 'all',
      hostId: null,
      from: { kind: 'session', sessionId: SESSION, projectPath: '/Users/me/code/app' },
    })
    expect(refreshes.map((r) => r.method)).not.toContain('market.acceptMcpTools')
    g2.expectNoCrash('Community MCP notice click')
  })

  it('opens the server page on the remote session host when the session belongs to another computer', async () => {
    const remoteHostId = 'a'.repeat(32)
    const remoteSessionId = `${remoteHostId}::remote-s1`
    const remotePath = onHost(remoteHostId, '/Users/studio/repo')
    const existing = useSessionsStore.getState().byId[SESSION]!
    // Local settings do not have this server; the remote host does.
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: [] },
      },
      loaded: true,
      error: null,
    })
    useSessionsStore.getState().upsert({
      ...existing,
      id: remoteSessionId,
      projectPath: remotePath,
    })
    const remoteScope = scopeOfHost(remoteHostId)
    remoteScope.useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: [makeServer('manual:context7')] },
      },
      loaded: true,
      error: null,
    })

    const { guard, view } = mountNotice(remoteSessionId, {
      kind: 'notice',
      id: 'mcp-remote-signin',
      severity: 'warning',
      title: 'context7 needs sign-in',
      description: 'Sign in on the server page.',
      mcpServer: { id: 'manual:context7', why: 'sign-in' },
    })
    await settle()

    fireEvent.click(view.getByRole('button', { name: 'Sign in' }))
    await settle()

    expect(useViewStore.getState().main).toEqual({
      kind: 'marketplace',
      item: 'mcp:manual:context7',
      tab: 'installed',
      subtab: 'all',
      hostId: remoteHostId,
      from: { kind: 'session', sessionId: remoteSessionId, projectPath: remotePath },
    })
    expect(refreshes.map((r) => r.method)).not.toContain('market.acceptMcpTools')
    forgetSession(remoteSessionId)
    guard.expectNoCrash('Remote MCP notice click')
  })

  it('hides the button once loaded host settings omit the server, and keeps showing it while settings are unread or failed', async () => {
    const entry: Extract<ThreadEntry, { kind: 'notice' }> = {
      kind: 'notice',
      id: 'mcp-deleted-check',
      severity: 'warning',
      title: 'context7 did not connect',
      description: 'Check its page in the Marketplace.',
      mcpServer: { id: 'manual:context7', why: 'failed' },
    }

    // Loaded without error and server absent -> button hidden.
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: [] },
      },
      loaded: true,
      error: null,
    })
    const { guard, view } = mountNotice(SESSION, entry)
    await settle()
    expect(view.queryByRole('button', { name: 'Open server' })).toBeNull()

    // Unread settings -> button shown.
    await act(async () => {
      useSettingsStore.setState({ loaded: false, error: null })
      await settle()
    })
    expect(view.getByRole('button', { name: 'Open server' })).toBeTruthy()

    // Failed settings read -> button still shown.
    await act(async () => {
      useSettingsStore.setState({ loaded: true, error: 'Host unreachable' })
      await settle()
    })
    expect(view.getByRole('button', { name: 'Open server' })).toBeTruthy()
    guard.expectNoCrash('MCP notice button visibility with settings state')
  })

  it('lets Back on an MCP server page opened from a session return to that session', async () => {
    const server = makeServer('manual:context7')
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: [server] },
      },
      loaded: true,
      error: null,
    })
    const from = {
      kind: 'session' as const,
      sessionId: SESSION,
      projectPath: '/Users/me/code/app',
    }
    const guard = mountGuard()
    const view = render(
      <ListingPage item="mcp:manual:context7" tab="installed" hostId={null} from={from} />,
      guard.rootOptions,
    )
    await settle()
    const backBtn = view.getByRole('button', { name: /Back to the session/i })
    fireEvent.click(backBtn)
    await settle()
    expect(useViewStore.getState().main).toEqual({ kind: 'session', sessionId: SESSION })
    guard.expectNoCrash('MCP server page back to session')
    view.unmount()

    useViewStore.setState({ main: { kind: 'launch' } })
    const g2 = mountGuard()
    const v2 = render(
      <ListingPage item="community:abcdefgh23" tab="installed" hostId={null} from={from} />,
      g2.rootOptions,
    )
    await settle()
    fireEvent.click(v2.getByRole('button', { name: /Back to the session/i }))
    await settle()
    expect(useViewStore.getState().main).toEqual({ kind: 'session', sessionId: SESSION })
    g2.expectNoCrash('Community MCP listing page back to session')
  })

  it('renders without a button when settings are unread and mcpServer is empty', async () => {
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS, loaded: false, error: null })
    const entry = {
      kind: 'notice' as const,
      id: 'mcp-malformed',
      severity: 'warning' as const,
      title: 'context7 did not connect',
      description: 'Open its page in the Marketplace.',
      mcpServer: {} as unknown as NonNullable<
        Extract<ThreadEntry, { kind: 'notice' }>['mcpServer']
      >,
    }
    const { guard, view } = mountNotice(SESSION, entry)
    await settle()
    expect(view.container.textContent).toContain(entry.title)
    expect(view.container.textContent).toContain(entry.description)
    expect(view.queryByRole('button')).toBeNull()
    const alert = view.container.querySelector('[data-slot="alert"]')
    expect(alert?.className).not.toContain('has-data-[slot=alert-action]:pr-36')
    guard.expectNoCrash('Malformed mcpServer while settings unread')
  })
})
