import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentsApi,
  HostMethod,
  HostParams,
  HostRequestParams,
  HostResult,
  SessionSummary,
} from '@shared/agent-host'
import type { BotChat, BotRequest } from '@shared/bots'
import type { BotWorkRequestEntry, PendingPermission, ThreadEntry, ToolEntry } from '@shared/thread'
import type { WorkflowSuggestion } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ChatWaitingRow } from '@renderer/features/bots/bot-task-rows'
import * as chatWaitingEntries from '@renderer/features/bots/use-chat-waiting-entries'
import {
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/overview/use-inbox-requests'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { resetSuggestionsStore, useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { mountGuard, seedStores, settle } from './fixtures'

function resetChatWaitingCache(): void {
  const mod = chatWaitingEntries as { resetChatWaitingStore?: () => void }
  mod.resetChatWaitingStore?.()
}

function observeSummary(summary: SessionSummary): void {
  const mod = chatWaitingEntries as {
    observeChatWaitingSummary?: (next: SessionSummary) => void
  }
  mod.observeChatWaitingSummary?.(summary)
}

const BASE_KETTU = window.kettu
const BOT_ID = 'release-bot'
const SESSION_ID = 'bot-main'

type RequestsResult = HostResult<'sessions.requests'>

function permission(requestId: string): PendingPermission {
  return {
    requestId,
    options: [
      { id: 'allow', name: 'Allow once', kind: 'allow_once' },
      { id: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  }
}

function questionEntry(id: string, text: string): ToolEntry {
  return {
    kind: 'tool',
    id,
    title: 'Ask user',
    toolKind: 'other',
    status: 'pending',
    content: [],
    locations: [],
    permission: permission(`req-${id}`),
    permissionResult: null,
    question: text,
  }
}

function routineWorkEntry(id: string, command: string): BotWorkRequestEntry {
  return {
    kind: 'bot_work_request',
    id,
    workSessionId: 'routine-run-session',
    workSessionTitle: 'Nightly release check',
    workAgentId: 'codex',
    workHostId: null,
    workHostName: null,
    toolTitle: 'Bash',
    toolKind: 'execute',
    locations: [],
    rawInput: command,
    permission: permission(`req-${id}`),
    permissionResult: null,
    after: null,
  }
}

function waitingSuggestion(
  id: string,
  name: string,
  overrides: Partial<WorkflowSuggestion> = {},
): WorkflowSuggestion {
  return {
    id,
    sessionId: SESSION_ID,
    purpose: 'start',
    source: { kind: 'library', workflowId: 'wf-ship' },
    workflow: {
      format: 2,
      name,
      description: 'Runs release checks',
      locales: {},
      sendBackLimit: 3,
      steps: [],
    },
    hash: 'wf-hash-1',
    approves: false,
    task: 'Check release',
    title: null,
    agentId: 'codex',
    tools: [],
    facts: { pastMs: null, runs: 0, worktree: null },
    answer: { kind: 'waiting' },
    createdAt: 1_000,
    ...overrides,
  }
}

function makeChat(title = 'Release thread'): BotChat {
  return {
    id: 'main',
    kind: 'main',
    title,
    sessionId: SESSION_ID,
    createdAt: 1_000,
    updatedAt: 2_000,
    archived: false,
  }
}

function makeSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    ...useSessionsStore.getState().byId[SESSION_ID]!,
    origin: 'bot_main',
    status: 'awaiting_permission',
    attention: 'permission',
    permissionCount: 1,
    updatedAt: 2_000,
    turnStartedAt: 1_500,
    ...overrides,
  }
}

function installRequestsMock(
  responder: (params: HostParams<'sessions.requests'>) => Promise<RequestsResult>,
) {
  const spy = vi.fn(responder)
  const baseRequest = BASE_KETTU.agents.request
  const requestAgents: AgentsApi['request'] = <M extends HostMethod>(
    method: M,
    params: HostRequestParams<M>,
  ): Promise<HostResult<M>> => {
    if (method === 'sessions.requests') {
      return spy(params as HostParams<'sessions.requests'>) as Promise<HostResult<M>>
    }
    return baseRequest(method, params)
  }

  const agentsProxy = new Proxy(BASE_KETTU.agents, {
    get(target, prop, receiver) {
      if (prop === 'request') return requestAgents
      return Reflect.get(target, prop, receiver)
    },
  })

  const kettuProxy = new Proxy(BASE_KETTU, {
    get(target, prop, receiver) {
      if (prop === 'agents') return agentsProxy
      return Reflect.get(target, prop, receiver)
    },
  })

  Object.defineProperty(window, 'kettu', { value: kettuProxy, configurable: true })
  return spy
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let guard: ReturnType<typeof mountGuard>

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  resetChatWaitingCache()
  resetInboxRequestsStore()
  resetSuggestionsStore()
  useThreadsStore.setState({ replicas: {} })
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  guard.expectNoCrash('ChatWaitingRow')
  guard.restore()
  Object.defineProperty(window, 'kettu', { value: BASE_KETTU, configurable: true })
  resetChatWaitingCache()
  resetInboxRequestsStore()
  resetSuggestionsStore()
  useBotsStore.setState({ requestsById: {} })
  useThreadsStore.setState({ replicas: {} })
})

function renderRow(summary: SessionSummary, waitingCount = 1, chat = makeChat()) {
  const bot = useBotsStore.getState().byId[BOT_ID]!
  return (
    <TooltipProvider>
      <ChatWaitingRow
        bot={bot}
        chat={chat}
        summary={summary}
        waitingCount={waitingCount}
        now={3_000}
        offline={null}
      />
    </TooltipProvider>
  )
}

describe('ChatWaitingRow waiting requests wiring', () => {
  it('keeps showing the previous ask while refetching 1 -> 2 without flashing the chat title', async () => {
    const first = deferred<RequestsResult>()
    const second = deferred<RequestsResult>()
    const queue = [first.promise, second.promise]
    let index = 0
    const requestsSpy = installRequestsMock(() => queue[index++]!)

    const firstQuestion = 'Keep the legacy fallback? Older hosts still need it.'
    const secondQuestion = 'Publish the release notes? Draft is ready.'
    const oneWaiting = makeSummary({ permissionCount: 1 })
    const twoWaiting = makeSummary({ permissionCount: 2 })

    const view = render(renderRow(oneWaiting, 1), guard.rootOptions)
    await settle()
    expect(requestsSpy).toHaveBeenCalledTimes(1)

    act(() => {
      first.resolve({
        entries: [questionEntry('q-1', firstQuestion)],
        askedAt: { 'q-1': 1_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Keep the legacy fallback?',
    )

    // Move from 1 waiting item to 2 while the second sessions.requests call is still in flight.
    act(() => {
      observeSummary(oneWaiting)
      observeSummary(twoWaiting)
      view.rerender(renderRow(twoWaiting, 2))
    })
    await settle()

    expect(requestsSpy).toHaveBeenCalledTimes(2)
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Keep the legacy fallback?',
    )
    expect(view.container.querySelector('.kbp-it__t')?.textContent).not.toBe('Release thread')

    act(() => {
      second.resolve({
        entries: [questionEntry('q-1', firstQuestion), questionEntry('q-2', secondQuestion)],
        askedAt: { 'q-1': 1_000, 'q-2': 2_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Keep the legacy fallback?',
    )
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe(
      '1 more waiting in this chat',
    )
  })

  it('does not refetch when updatedAt advances ten times in the same turn with unchanged permissionCount', async () => {
    const requestsSpy = installRequestsMock(async () => ({
      entries: [questionEntry('q-stable', 'Confirm deployment target? Staging is ready.')],
      askedAt: { 'q-stable': 1_000 },
      suggestions: [],
    }))

    const initial = makeSummary({ permissionCount: 1, updatedAt: 2_000, turnStartedAt: 1_500 })
    act(() => {
      observeSummary(initial)
    })
    const view = render(renderRow(initial, 1), guard.rootOptions)
    await settle()

    expect(requestsSpy).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Confirm deployment target?',
    )

    for (let step = 1; step <= 10; step += 1) {
      const next = makeSummary({
        permissionCount: 1,
        updatedAt: 2_000 + step * 100,
        turnStartedAt: 1_500,
      })
      act(() => {
        observeSummary(next)
        view.rerender(renderRow(next, 1))
      })
    }
    await settle()

    expect(requestsSpy).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Confirm deployment target?',
    )
  })

  it('refetches on same-frame 1 -> 0 -> 1 with unchanged updatedAt and turnStartedAt and drops late stale responses', async () => {
    const first = deferred<RequestsResult>()
    const secondSlow = deferred<RequestsResult>()
    const thirdFast = deferred<RequestsResult>()
    const queue = [first.promise, secondSlow.promise, thirdFast.promise]
    let index = 0
    const requestsSpy = installRequestsMock(() => queue[index++]!)

    const steady = makeSummary({ permissionCount: 1, updatedAt: 2_000, turnStartedAt: 1_500 })
    const cleared = makeSummary({ permissionCount: 0, updatedAt: 2_000, turnStartedAt: 1_500 })

    act(() => {
      observeSummary(steady)
    })
    const view = render(renderRow(steady, 1), guard.rootOptions)
    await settle()
    expect(requestsSpy).toHaveBeenCalledTimes(1)

    act(() => {
      first.resolve({
        entries: [questionEntry('q-old', 'Keep the legacy cache? It slows down startup.')],
        askedAt: { 'q-old': 2_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Keep the legacy cache?')

    // Feed 1 -> 0 -> 1 before batching with identical updatedAt and turnStartedAt.
    act(() => {
      observeSummary(cleared)
      observeSummary(steady)
    })
    await settle()
    expect(requestsSpy).toHaveBeenCalledTimes(2)

    // Another 1 -> 0 -> 1 supersedes the slow second response.
    act(() => {
      observeSummary(cleared)
      observeSummary(steady)
    })
    await settle()
    expect(requestsSpy).toHaveBeenCalledTimes(3)

    act(() => {
      thirdFast.resolve({
        entries: [questionEntry('q-new', 'Ship hotfix v0.2.15? Changelog is ready.')],
        askedAt: { 'q-new': 4_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Ship hotfix v0.2.15?')

    // Late resolution of the superseded second request must be discarded.
    act(() => {
      secondSlow.resolve({
        entries: [questionEntry('q-stale', 'Stale question that should be ignored?')],
        askedAt: { 'q-stale': 3_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Ship hotfix v0.2.15?')
  })

  it('falls back to chat title without keeping a stale ask on failure, leaves Overview cache intact, and retries on next change', async () => {
    const overviewEntry: ThreadEntry = questionEntry('ov-1', 'Existing Overview question?')
    useInboxRequestsStore.getState().setBucket(SESSION_ID, {
      signature: '1:local:0:1',
      entries: [overviewEntry],
      askedAt: { 'ov-1': 1_000 },
      suggestions: [],
      loaded: true,
      error: null,
    })

    const oldQuestion = 'Old question before failure? Should not linger.'
    const recoveredQuestion = 'Should we cut the release branch now? Tests are green.'
    let attempt = 0
    const requestsSpy = installRequestsMock(async (): Promise<RequestsResult> => {
      attempt += 1
      if (attempt === 1) {
        return {
          entries: [questionEntry('q-old', oldQuestion)],
          askedAt: { 'q-old': 1_000 },
          suggestions: [],
        }
      }
      if (attempt === 2) throw new Error('temporary rpc failure')
      return {
        entries: [questionEntry('q-retry', recoveredQuestion)],
        askedAt: { 'q-retry': 2_500 },
        suggestions: [],
      }
    })

    const oneWaiting = makeSummary({ permissionCount: 1 })
    const twoWaiting = makeSummary({ permissionCount: 2 })
    act(() => {
      observeSummary(oneWaiting)
    })
    const view = render(renderRow(oneWaiting, 1), guard.rootOptions)
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Old question before failure?',
    )

    // Refetch triggered by 1 -> 2 fails: must clear the stale ask and fall back to chat title.
    act(() => {
      observeSummary(twoWaiting)
      view.rerender(renderRow(twoWaiting, 2))
    })
    await settle()

    expect(requestsSpy).toHaveBeenCalledTimes(2)
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Release thread')
    expect(useInboxRequestsStore.getState().bySession[SESSION_ID]).toEqual({
      signature: '1:local:0:1',
      entries: [overviewEntry],
      askedAt: { 'ov-1': 1_000 },
      suggestions: [],
      loaded: true,
      error: null,
    })

    // Next waiting change retries and displays the newly fetched question.
    act(() => {
      observeSummary(oneWaiting)
      view.rerender(renderRow(oneWaiting, 1))
    })
    await settle()

    expect(requestsSpy).toHaveBeenCalledTimes(3)
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Should we cut the release branch now?',
    )
    expect(view.container.querySelector('.kbp-it__t')?.getAttribute('title')).toBe(
      recoveredQuestion,
    )
    expect(useInboxRequestsStore.getState().bySession[SESSION_ID]?.entries).toEqual([overviewEntry])
  })

  it('ignores a passed workflow suggestion present only in useSuggestionsStore', async () => {
    const passedSuggestion = waitingSuggestion('sug-passed', 'Old skipped workflow', {
      createdAt: 500,
    })
    useSuggestionsStore.getState().receive(passedSuggestion)

    installRequestsMock(async () => ({
      entries: [questionEntry('q-current', 'Should we tag v0.2.15 now? Release notes are done.')],
      askedAt: { 'q-current': 2_000 },
      suggestions: [],
    }))

    const view = render(
      renderRow(makeSummary({ permissionCount: 1, updatedAt: 2_000 }), 1),
      guard.rootOptions,
    )
    await settle()

    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Should we tag v0.2.15 now?',
    )
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe('Release thread')
  })

  it('excludes escalated routine approvals so direct chat questions show with zero more waiting', async () => {
    const routineRequest = {
      id: 'req-routine-1',
      botId: BOT_ID,
      title: 'Nightly release check',
      prompt: 'Run nightly release check',
      source: { kind: 'routine' },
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
      sessionId: 'routine-run-session',
      status: 'waiting_user',
      escalatedSessionId: SESSION_ID,
      escalatedEntryId: 'routine-card-1',
      summary: null,
      error: null,
      dedupKey: null,
      createdAt: 1_000,
      updatedAt: 1_500,
      startedAt: 1_000,
      endedAt: null,
      archivedAt: null,
    } as BotRequest

    useBotsStore.setState({ requestsById: { [routineRequest.id]: routineRequest } })

    installRequestsMock(async () => ({
      entries: [
        routineWorkEntry('routine-card-1', 'pnpm test --filter release'),
        questionEntry('direct-q-1', 'Should we notify the release channel? Draft is ready.'),
      ],
      askedAt: {
        'routine-card-1': 1_000,
        'direct-q-1': 2_000,
      },
      suggestions: [],
    }))

    const view = render(
      renderRow(makeSummary({ permissionCount: 1, updatedAt: 2_000 }), 1),
      guard.rootOptions,
    )
    await settle()

    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Should we notify the release channel?',
    )
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe('Release thread')
  })

  it('displays waiting workflow suggestions returned by sessions.requests', async () => {
    installRequestsMock(async () => ({
      entries: [],
      askedAt: {},
      suggestions: [waitingSuggestion('sug-1', 'Release preflight')],
    }))

    const view = render(
      renderRow(makeSummary({ permissionCount: 1, updatedAt: 2_000 }), 1),
      guard.rootOptions,
    )
    await settle()

    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Release preflight')
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe('Release thread')
  })
})
