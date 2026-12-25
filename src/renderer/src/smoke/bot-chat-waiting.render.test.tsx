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
import { resetSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { mountGuard, seedStores, settle } from './fixtures'

function resetChatWaitingCache(): void {
  const mod = chatWaitingEntries as { resetChatWaitingStore?: () => void }
  mod.resetChatWaitingStore?.()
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

function waitingSuggestion(id: string, name: string): WorkflowSuggestion {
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
  it('keeps Overview inbox cache intact on failure, falls back to chat title, and retries on next update', async () => {
    const overviewEntry: ThreadEntry = questionEntry('ov-1', 'Existing Overview question?')
    useInboxRequestsStore.getState().setBucket(SESSION_ID, {
      signature: '1:local:0:1',
      entries: [overviewEntry],
      askedAt: { 'ov-1': 1_000 },
      suggestions: [],
      loaded: true,
      error: null,
    })

    const nextQuestion = 'Should we cut the release branch now? Tests are green.'
    let attempt = 0
    const requestsSpy = installRequestsMock(async () => {
      attempt += 1
      if (attempt === 1) throw new Error('temporary rpc failure')
      return {
        entries: [questionEntry('q-retry', nextQuestion)],
        askedAt: { 'q-retry': 2_500 },
        suggestions: [],
      }
    })

    const view = render(renderRow(makeSummary({ updatedAt: 2_000 })), guard.rootOptions)
    await settle()

    expect(requestsSpy).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Release thread')
    expect(useInboxRequestsStore.getState().bySession[SESSION_ID]).toEqual({
      signature: '1:local:0:1',
      entries: [overviewEntry],
      askedAt: { 'ov-1': 1_000 },
      suggestions: [],
      loaded: true,
      error: null,
    })

    act(() => {
      view.rerender(renderRow(makeSummary({ updatedAt: 2_500 })))
    })
    await settle()

    expect(requestsSpy).toHaveBeenCalledTimes(2)
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Should we cut the release branch now?',
    )
    expect(view.container.querySelector('.kbp-it__t')?.getAttribute('title')).toBe(nextQuestion)
    expect(useInboxRequestsStore.getState().bySession[SESSION_ID]?.entries).toEqual([overviewEntry])
  })

  it('refetches when the waiting item changes at the same permissionCount and drops late stale responses', async () => {
    const firstSlow = deferred<RequestsResult>()
    const secondFast = deferred<RequestsResult>()
    const thirdLatest = deferred<RequestsResult>()
    const queue = [firstSlow.promise, secondFast.promise, thirdLatest.promise]
    let callIndex = 0
    const requestsSpy = installRequestsMock(() => queue[callIndex++]!)

    const view = render(
      renderRow(makeSummary({ permissionCount: 1, updatedAt: 2_000 })),
      guard.rootOptions,
    )
    await settle()
    expect(requestsSpy).toHaveBeenCalledTimes(1)

    act(() => {
      firstSlow.resolve({
        entries: [questionEntry('q-old', 'Keep the legacy cache? It slows down startup.')],
        askedAt: { 'q-old': 2_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Keep the legacy cache?')

    // Same permissionCount (1), different item arrived (updatedAt moved forward).
    act(() => {
      view.rerender(renderRow(makeSummary({ permissionCount: 1, updatedAt: 3_000 })))
    })
    await settle()
    expect(requestsSpy).toHaveBeenCalledTimes(2)

    // Before the second request finishes, a third item replaces it and answers first.
    act(() => {
      view.rerender(renderRow(makeSummary({ permissionCount: 1, updatedAt: 4_000 })))
    })
    await settle()
    expect(requestsSpy).toHaveBeenCalledTimes(3)

    act(() => {
      thirdLatest.resolve({
        entries: [questionEntry('q-new', 'Ship hotfix v0.2.15? Changelog is ready.')],
        askedAt: { 'q-new': 4_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Ship hotfix v0.2.15?')

    // Late resolution of the superseded second request must be discarded.
    act(() => {
      secondFast.resolve({
        entries: [questionEntry('q-stale', 'Stale question that should be ignored?')],
        askedAt: { 'q-stale': 3_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Ship hotfix v0.2.15?')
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
    // moreCount is 0: desc shows the chat title rather than "1 more waiting in this chat".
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
