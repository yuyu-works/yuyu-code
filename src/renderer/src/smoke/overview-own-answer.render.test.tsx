import { act, cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALREADY_ANSWERED, type SessionSummary } from '@shared/agent-host'
import { PortRequestError } from '@shared/port-rpc'
import type {
  AgentId,
  DecisionEntry,
  BotWorkRequestEntry,
  ProjectMcpEntry,
  ThreadEntry,
  ToolEntry,
} from '@shared/thread'
import type { WorkflowSuggestion } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import OverviewPage from '@renderer/features/overview/overview-page'
import {
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/overview/use-inbox-requests'
import { useOverviewUiStore } from '@renderer/features/overview/use-overview'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  getProtectedOverlayRoots,
  queryProtectedEntryControl,
} from '@renderer/lib/protected-surface'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { mountGuard, seedStores } from './fixtures'

MotionGlobalConfig.skipAnimations = true

const SESSION_ID = 'ov-own-session'
const PROJECT_PATH = '/Users/me/code/app'
const AGENT_ID = 'claude-code' as AgentId
const NOW = 1_770_000_000_000

interface PendingRpc {
  method: string
  params: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

let pendingRpcs: PendingRpc[] = []
let mockSessionRequests: Record<
  string,
  { entries: ThreadEntry[]; suggestions: WorkflowSuggestion[]; askedAt: Record<string, number> }
> = {}
let guard: ReturnType<typeof mountGuard>
let originalAgents: unknown
let originalHosts: unknown
let originalOffsetWidth: PropertyDescriptor | undefined

function rpcsOf(method: string): PendingRpc[] {
  return pendingRpcs.filter((rpc) => rpc.method === method)
}

function alreadyAnsweredError(device: { id: string; name: string } | null): PortRequestError {
  return new PortRequestError({
    code: 'not_found',
    message: 'Already answered',
    data: {
      reason: ALREADY_ANSWERED,
      device,
    },
  })
}

function makeSessionSummary(permissionCount = 1): SessionSummary {
  return {
    id: SESSION_ID,
    agentId: AGENT_ID,
    projectPath: PROJECT_PATH,
    scratch: false,
    title: 'Deploy helper',
    status: permissionCount > 0 ? 'awaiting_permission' : 'ready',
    attention: permissionCount > 0 ? 'permission' : 'none',
    permissionCount,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 1_000,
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
    turnStartedAt: NOW - 5_000,
    phase: permissionCount > 0 ? 'approval' : null,
  }
}

function makePermissionEntry(id = 'tool-1', requestId = 'req-1', rawInput = 'ls -la'): ToolEntry {
  return {
    kind: 'tool',
    id,
    title: 'Run shell command',
    toolKind: 'execute',
    status: 'pending',
    locations: [],
    content: [],
    rawInput,
    permission: {
      requestId,
      risk: 'risky',
      options: [
        { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
      ],
    },
    permissionResult: null,
  }
}

function makeDecisionEntry(id = 'dec-1'): DecisionEntry {
  return {
    kind: 'decision',
    id,
    format: 1,
    version: 1,
    title: 'Pick storage format',
    context: 'Choose the storage format for snapshots.',
    options: [
      {
        id: 'opt-json',
        label: 'JSON',
        summary: 'Human readable',
        then: 'Write JSON snapshots',
        recommended: true,
        preview: { kind: 'html', htmlBlob: 'blob-json' },
      },
      {
        id: 'opt-bin',
        label: 'Binary',
        summary: 'Compact',
        then: 'Write binary snapshots',
        preview: { kind: 'html', htmlBlob: 'blob-bin' },
      },
    ],
    compare: 'side',
    blocking: true,
    status: 'waiting',
    answer: null,
    fallbackMarkdown: 'Choose JSON or Binary.',
    after: null,
    at: NOW - 2_000,
  }
}

function makeProjectMcpEntry(id = 'mcp-1'): ProjectMcpEntry {
  return {
    kind: 'project_mcp',
    id,
    servers: [{ name: 'docs', target: 'npx @docs/mcp' }],
    decision: null,
    after: null,
  }
}

function makeSuggestion(id = 'wfs-1'): WorkflowSuggestion {
  return {
    id,
    sessionId: SESSION_ID,
    purpose: 'start',
    source: { kind: 'library', workflowId: 'wf-1' },
    workflow: {
      format: 1,
      name: 'Release check',
      description: 'Run release checks',
      locales: {},
      sendBackLimit: 2,
      steps: [],
    },
    hash: 'hash-1',
    approves: false,
    task: 'Verify release build',
    title: 'Release check',
    agentId: AGENT_ID,
    tools: [],
    facts: { pastMs: null, runs: 0, worktree: false },
    answer: { kind: 'waiting' },
    createdAt: NOW - 2_000,
  }
}

function seedEntries(entries: readonly ThreadEntry[], askedAt: Record<string, number> = {}): void {
  const summary = makeSessionSummary(entries.length)
  useSessionsStore.getState().setAll([summary])
  useSessionsStore.setState({ loaded: true, error: null })
  const byId: Record<string, ThreadEntry> = {}
  const resolvedAskedAt: Record<string, number> = {}
  entries.forEach((entry, index) => {
    byId[entry.id] = entry
    resolvedAskedAt[entry.id] = askedAt[entry.id] ?? NOW - (index + 1) * 1_000
  })
  useThreadsStore.setState((s) => ({
    replicas: {
      ...s.replicas,
      [SESSION_ID]: {
        status: 'ready',
        error: null,
        state: {
          order: entries.map((entry) => entry.id),
          byId,
          session: {
            id: SESSION_ID,
            agentId: AGENT_ID,
            projectPath: PROJECT_PATH,
            status: 'ready',
            origin: 'user',
            parentId: null,
            title: summary.title,
            commands: [],
            config: [],
            queue: [],
          },
        },
      },
    } as never,
  }))
  mockSessionRequests[SESSION_ID] = {
    entries: [...entries],
    suggestions: [],
    askedAt: resolvedAskedAt,
  }
  useInboxRequestsStore.setState({
    bySession: {
      [SESSION_ID]: {
        entries: [...entries],
        suggestions: [],
        askedAt: resolvedAskedAt,
        loaded: true,
        error: null,
        signature: '',
      },
    },
    versions: {},
  })
}

function updateEntriesInStores(
  settled: ThreadEntry,
  remainingWaiting: readonly ThreadEntry[],
  askedAt: Record<string, number> = {},
): void {
  const summary = makeSessionSummary(remainingWaiting.length)
  useSessionsStore.setState((s) => ({
    byId: { ...s.byId, [SESSION_ID]: summary },
  }))
  useThreadsStore.setState((s) => {
    const replica = s.replicas[SESSION_ID]
    if (!replica?.state) return s
    return {
      replicas: {
        ...s.replicas,
        [SESSION_ID]: {
          ...replica,
          state: {
            ...replica.state,
            byId: {
              ...replica.state.byId,
              [settled.id]: settled,
            },
          },
        },
      },
    }
  })
  mockSessionRequests[SESSION_ID] = {
    entries: [...remainingWaiting],
    suggestions: [],
    askedAt,
  }
  useInboxRequestsStore.setState({
    bySession: {
      [SESSION_ID]: {
        entries: [...remainingWaiting],
        suggestions: [],
        askedAt,
        loaded: true,
        error: null,
        signature: '',
      },
    },
    versions: {},
  })
}

function seedEntry(entry: ThreadEntry): void {
  const summary = makeSessionSummary(1)
  useSessionsStore.getState().setAll([summary])
  useSessionsStore.setState({ loaded: true, error: null })
  useThreadsStore.setState((s) => ({
    replicas: {
      ...s.replicas,
      [SESSION_ID]: {
        status: 'ready',
        error: null,
        state: {
          order: [entry.id],
          byId: { [entry.id]: entry },
          session: {
            id: SESSION_ID,
            agentId: AGENT_ID,
            projectPath: PROJECT_PATH,
            status: 'ready',
            origin: 'user',
            parentId: null,
            title: summary.title,
            commands: [],
            config: [],
            queue: [],
          },
        },
      },
    } as never,
  }))
  mockSessionRequests[SESSION_ID] = {
    entries: [entry],
    suggestions: [],
    askedAt: { [entry.id]: NOW - 2_000 },
  }
  useInboxRequestsStore.setState({
    bySession: {
      [SESSION_ID]: {
        entries: [entry],
        suggestions: [],
        askedAt: { [entry.id]: NOW - 2_000 },
        loaded: true,
        error: null,
        signature: '',
      },
    },
    versions: {},
  })
}

function settleEntryInStores(settled: ThreadEntry): void {
  const summary = makeSessionSummary(0)
  useSessionsStore.setState((s) => ({
    byId: { ...s.byId, [SESSION_ID]: summary },
  }))
  useThreadsStore.setState((s) => {
    const replica = s.replicas[SESSION_ID]
    if (!replica?.state) return s
    return {
      replicas: {
        ...s.replicas,
        [SESSION_ID]: {
          ...replica,
          state: {
            ...replica.state,
            byId: {
              ...replica.state.byId,
              [settled.id]: settled,
            },
          },
        },
      },
    }
  })
  mockSessionRequests[SESSION_ID] = { entries: [], suggestions: [], askedAt: {} }
  useInboxRequestsStore.setState({
    bySession: {
      [SESSION_ID]: {
        entries: [],
        suggestions: [],
        askedAt: {},
        loaded: true,
        error: null,
        signature: '',
      },
    },
    versions: {},
  })
}

function seedSuggestion(suggestion: WorkflowSuggestion): void {
  const summary = makeSessionSummary(1)
  useSessionsStore.getState().setAll([summary])
  useSessionsStore.setState({ loaded: true, error: null })
  useSuggestionsStore.setState({
    byId: { [suggestion.id]: suggestion },
    pressed: {},
    editing: {},
    sessions: {},
  })
  mockSessionRequests[SESSION_ID] = { entries: [], suggestions: [suggestion], askedAt: {} }
  useInboxRequestsStore.setState({
    bySession: {
      [SESSION_ID]: {
        entries: [],
        suggestions: [suggestion],
        askedAt: {},
        loaded: true,
        error: null,
        signature: '',
      },
    },
    versions: {},
  })
}

function settleSuggestionInStores(settled: WorkflowSuggestion): void {
  const summary = makeSessionSummary(0)
  useSessionsStore.setState((s) => ({
    byId: { ...s.byId, [SESSION_ID]: summary },
  }))
  useSuggestionsStore.setState((s) => ({
    byId: { ...s.byId, [settled.id]: settled },
  }))
  mockSessionRequests[SESSION_ID] = { entries: [], suggestions: [], askedAt: {} }
  useInboxRequestsStore.setState({
    bySession: {
      [SESSION_ID]: {
        entries: [],
        suggestions: [],
        askedAt: {},
        loaded: true,
        error: null,
        signature: '',
      },
    },
    versions: {},
  })
}

function queryInTree<T extends Element>(root: ParentNode, selector: string): T | null {
  const direct = root.querySelector<T>(selector)
  if (direct) return direct
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) {
      const found = queryInTree<T>(el.shadowRoot, selector)
      if (found) return found
    }
  }
  for (const overlayRoot of getProtectedOverlayRoots()) {
    const found = overlayRoot.querySelector<T>(selector)
    if (found) return found
  }
  return null
}

function queryButtonIn(
  container: HTMLElement,
  entryId: string,
  selector: string,
): HTMLButtonElement {
  const found = queryInTree<HTMLButtonElement>(container, selector)
  if (found) return found
  const protectedBtn = queryProtectedEntryControl(entryId, selector) as HTMLButtonElement | null
  if (protectedBtn) return protectedBtn
  throw new Error(`Button matching ${selector} not found for entry ${entryId}`)
}

function hasUndoBanner(container: HTMLElement): boolean {
  const sent = container.querySelector('.k-ov-sent')
  if (!sent) return false
  const buttons = [...sent.querySelectorAll('button')]
  return buttons.some((button) => button.textContent?.includes('Undo') ?? false)
}

async function flushRender(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      await vi.dynamicImportSettled()
      await Promise.resolve()
    })
  }
}

beforeEach(async () => {
  await applyLanguage('en')
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  pendingRpcs = []
  mockSessionRequests = {}
  const api = window.kettu as unknown as Record<string, unknown>
  originalAgents = api.agents
  originalHosts = api.hosts
  originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 1200,
  })
  const noop = () => () => {}
  const handleRequest = (method: string, params: unknown): Promise<unknown> => {
    if (method === 'sessions.requests') {
      const sessionId = (params as { sessionId?: string })?.sessionId ?? ''
      const mock = mockSessionRequests[sessionId]
      return Promise.resolve({
        entries: mock?.entries ?? [],
        suggestions: mock?.suggestions ?? [],
        askedAt: mock?.askedAt ?? {},
      })
    }
    if (method === 'sessions.runningWork') return Promise.resolve({ sessions: [] })
    if (method === 'sessions.show' || method === 'sessions.open' || method === 'sessions.blob')
      return Promise.resolve({ bytes: '' })
    if (method === 'agentInbox.list') return Promise.resolve({ items: [] })
    return new Promise((resolve, reject) => {
      pendingRpcs.push({
        method,
        params: (params ?? {}) as Record<string, unknown>,
        resolve,
        reject,
      })
    })
  }
  const served = (requestFn: (...args: unknown[]) => Promise<unknown>) =>
    new Proxy({} as Record<PropertyKey, unknown>, {
      get: (_target, key) => (key === 'request' ? requestFn : noop),
    })
  api.agents = served((method: unknown, params: unknown) => handleRequest(String(method), params))
  api.hosts = served((_host: unknown, method: unknown, params: unknown) =>
    handleRequest(String(method), params),
  )

  seedStores()
  useBotsStore.setState({ requestsById: {} })
  useAgentInboxStore.setState({ byId: {}, order: [], loaded: true } as never)
  useViewStore.setState({
    main: { kind: 'overview' },
    settings: { open: false, tab: 'general' },
    searchOpen: false,
    shortcutsOpen: false,
  } as never)
  useOverviewUiStore.setState({
    tab: 'review',
    tabLocked: true,
    hostFilter: null,
    pickedOpen: null,
    pickedDone: null,
    enlargedKey: null,
    queueFilter: 'all',
    drawerOpen: false,
    deferredBlocking: {},
    recentDoneBlocking: [],
    dismissedAlerts: [],
  })
  resetInboxRequestsStore()
  useThreadsStore.setState({ replicas: {} })
  useSuggestionsStore.setState({ byId: {}, pressed: {}, editing: {}, sessions: {} })
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  guard.restore()
  const api = window.kettu as unknown as Record<string, unknown>
  api.agents = originalAgents
  api.hosts = originalHosts
  if (originalOffsetWidth) {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
  } else {
    delete (HTMLElement.prototype as { offsetWidth?: unknown }).offsetWidth
  }
})

async function renderOverview() {
  const result = render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
    guard.rootOptions,
  )
  await flushRender()
  guard.expectNoCrash('mount overview')
  return result
}

describe('Overview own-answer detection (#1453)', () => {
  it('shows undo and records done when own permission answer succeeds with a deviceName on the settled entry', async () => {
    const entry = makePermissionEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      allowBtn.click()
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'web-browser-1', name: 'Safari on Mac' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    expect(useOverviewUiStore.getState().recentDoneBlocking[0]?.declined).toBe(false)

    // Hold banner stays visible until the fake 1.2s timer explicitly elapses.
    act(() => {
      vi.advanceTimersByTime(1_199)
    })
    expect(hasUndoBanner(container)).toBe(true)
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(hasUndoBanner(container)).toBe(false)
    guard.expectNoCrash('own permission answer with deviceName')
  })

  it('stays quiet with no undo or done record when another device answered first (even with the same device name)', async () => {
    const entry = makePermissionEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      allowBtn.click()
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.reject(
        alreadyAnsweredError({ id: 'other-mac', name: 'MacBook Pro' }),
      )
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'other-mac', name: 'MacBook Pro' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)
    guard.expectNoCrash('already answered elsewhere')
  })

  it('waits when the item leaves the list before the RPC reply, then settles once our RPC succeeds', async () => {
    const entry = makePermissionEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      allowBtn.click()
    })

    // List removes the item before permissions.respond resolves.
    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'web-browser-1', name: 'Chrome on Mac' },
        },
      })
    })
    await flushRender()

    // Must wait for the RPC outcome instead of guessing early.
    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('list changed before RPC resolved')
  })

  it('waits when the item leaves the list first and stays quiet if the RPC then reports already answered', async () => {
    const entry = makePermissionEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      allowBtn.click()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'phone-1', name: 'iPhone' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.reject(
        alreadyAnsweredError({ id: 'phone-1', name: 'iPhone' }),
      )
      await Promise.resolve()
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)
    guard.expectNoCrash('list changed before already_answered')
  })

  it('keeps the request open and shows the error when answering fails with a non-already-answered error', async () => {
    const entry = makePermissionEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      allowBtn.click()
    })

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.reject(new Error('Network down'))
      await Promise.resolve()
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)
    expect(container.textContent).toContain('Network down')
    guard.expectNoCrash('ordinary answer failure')
  })

  it('shows undo and records done for embedded DecisionFullCard when own answer succeeds with deviceName', async () => {
    const entry = makeDecisionEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    const confirmBtn = queryButtonIn(container, entry.id, '.ks-dec__btn--primary')
    act(() => {
      confirmBtn.click()
    })

    expect(rpcsOf('decisions.answer')).toHaveLength(1)

    await act(async () => {
      rpcsOf('decisions.answer')[0]?.resolve({ answeredAt: NOW + 50, undoUntil: NOW + 10_000 })
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'answered',
        answer: {
          kind: 'pick',
          optionId: 'opt-json',
          optionLabel: 'JSON',
          answeredAt: NOW + 50,
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('decision card own answer with deviceName')
  })

  it('shows undo and records done for embedded AccessCard (ProjectMcpEntry) when own answer succeeds with deviceName', async () => {
    const entry = makeProjectMcpEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '.ui-prc__btn--primary')
    act(() => {
      allowBtn.click()
    })

    expect(rpcsOf('sessions.answerProjectMcp')).toHaveLength(1)

    await act(async () => {
      rpcsOf('sessions.answerProjectMcp')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        decision: 'use',
        device: { id: 'remote-mac', name: 'Office Mac' },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('project MCP card own answer with deviceName')
  })

  it('tracks WorkflowSuggestionCard decline through Overview and stays quiet when conflict error is returned', async () => {
    const suggestion = makeSuggestion()
    seedSuggestion(suggestion)
    const { container } = await renderOverview()

    const denyBtn = queryInTree<HTMLButtonElement>(container, '.ui-apc__deny')
    expect(denyBtn).not.toBeNull()
    act(() => {
      denyBtn?.click()
    })

    expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(1)

    await act(async () => {
      rpcsOf('workflows.answerSuggestion')[0]?.reject(
        new PortRequestError({ code: 'conflict', message: 'Already answered' }),
      )
      await Promise.resolve()
    })

    act(() => {
      settleSuggestionInStores({
        ...suggestion,
        answer: { kind: 'declined' },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)
    guard.expectNoCrash('suggestion card answered elsewhere')
  })

  it('handles keyboard primary shortcut with deviceName on settled entry', async () => {
    const entry = makePermissionEntry()
    seedEntry(entry)
    const { container } = await renderOverview()

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
      )
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('keyboard shortcut own answer with deviceName')
  })

  it('shows undo and records done for enlarged DecisionFullCard when own answer succeeds with deviceName', async () => {
    const entry = makeDecisionEntry('dec-enlarged')
    seedEntry(entry)
    useOverviewUiStore.setState({
      pickedOpen: `${SESSION_ID}:${entry.id}`,
      enlargedKey: `${SESSION_ID}:${entry.id}`,
    })
    const { container } = await renderOverview()

    const confirmBtn = queryButtonIn(container, entry.id, '.ks-dec__btn--primary')
    act(() => {
      confirmBtn.click()
    })

    expect(rpcsOf('decisions.answer')).toHaveLength(1)

    await act(async () => {
      rpcsOf('decisions.answer')[0]?.resolve({ answeredAt: NOW + 50, undoUntil: NOW + 10_000 })
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'answered',
        answer: {
          kind: 'pick',
          optionId: 'opt-json',
          optionLabel: 'JSON',
          answeredAt: NOW + 50,
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('enlarged decision card own answer with deviceName')
  })

  it('handles keyboard decline shortcut (Escape) with deviceName on settled entry', async () => {
    const entry = makePermissionEntry('tool-kb-deny', 'req-kb-deny')
    seedEntry(entry)
    const { container } = await renderOverview()

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'reject-once',
          kind: 'reject_once',
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    expect(useOverviewUiStore.getState().recentDoneBlocking[0]?.declined).toBe(true)
    guard.expectNoCrash('keyboard decline shortcut with deviceName')
  })

  it('shows undo and records done for WorkflowSuggestionCard when own decline succeeds', async () => {
    const suggestion = makeSuggestion('wfs-own-ok')
    seedSuggestion(suggestion)
    const { container } = await renderOverview()

    const denyBtn = queryInTree<HTMLButtonElement>(container, '.ui-apc__deny')
    expect(denyBtn).not.toBeNull()
    act(() => {
      denyBtn?.click()
    })

    expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(1)

    const settled: WorkflowSuggestion = { ...suggestion, answer: { kind: 'declined' } }
    await act(async () => {
      rpcsOf('workflows.answerSuggestion')[0]?.resolve(settled)
      await Promise.resolve()
    })

    act(() => {
      settleSuggestionInStores(settled)
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    expect(useOverviewUiStore.getState().recentDoneBlocking[0]?.declined).toBe(true)
    guard.expectNoCrash('suggestion card own decline')
  })

  it('shows undo and records done for Bot work request permission with deviceName on settled entry', async () => {
    const entry: BotWorkRequestEntry = {
      kind: 'bot_work_request',
      id: 'bwr-1',
      workSessionId: 'work-sess-1',
      workSessionTitle: 'Release job',
      workAgentId: AGENT_ID,
      workHostId: null,
      workHostName: null,
      toolTitle: 'Run deploy script',
      toolKind: 'execute',
      locations: [],
      rawInput: 'npm run deploy',
      permission: {
        requestId: 'req-bwr-1',
        risk: 'risky',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
      after: null,
    }
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      allowBtn.click()
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'remote-mac', name: 'MacBook Pro' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('bot work request own answer with deviceName')
  })

  it('shows undo and records done for native plan approval with deviceName and allows clicking Undo', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'plan-1',
      title: 'Review implementation plan',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-plan-1',
        plan: { markdown: '# Ship v2\n\n- Update tests', previous: null },
        options: [
          { id: 'exit-plan-default', name: 'Approve plan', kind: 'allow_once', preferred: true },
          { id: 'keep-planning', name: 'Request changes', kind: 'reject_once', note: true },
        ],
      },
      permissionResult: null,
    }
    seedEntry(entry)
    const { container } = await renderOverview()

    const approveBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      approveBtn.click()
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'exit-plan-default',
          kind: 'allow_once',
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)

    // Clicking Undo sends the hold-off note via sessions.queue + sessions.sendNow.
    const undoBtn = [...container.querySelectorAll('.k-ov-sent button')].find((button) =>
      button.textContent?.includes('Undo'),
    ) as HTMLButtonElement | undefined
    expect(undoBtn).toBeDefined()
    act(() => {
      undoBtn?.click()
    })
    await act(async () => {
      rpcsOf('sessions.queue')[0]?.resolve({ itemId: 'undo-item-1' })
      await Promise.resolve()
    })
    expect(rpcsOf('sessions.sendNow')).toHaveLength(1)
    await act(async () => {
      rpcsOf('sessions.sendNow')[0]?.resolve({})
      await Promise.resolve()
    })
    guard.expectNoCrash('plan approval with deviceName and undo')
  })

  it('shows undo and records done for embedded QuestionCard with deviceName', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'q-1',
      title: 'Ask user',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-q-1',
        questions: [
          {
            header: 'Deploy target',
            question: 'Which environment should receive this build?',
            multiSelect: false,
            options: [{ label: 'Staging' }, { label: 'Production' }],
            allowsText: false,
            secret: false,
          },
        ],
        options: [{ id: 'opt-0', name: 'Staging', kind: 'allow_once' }],
      },
      permissionResult: null,
    }
    seedEntry(entry)
    const { container } = await renderOverview()

    const optionBtn = queryButtonIn(container, entry.id, 'button.ui-xcc__row')
    act(() => {
      optionBtn.click()
    })
    await flushRender()

    const submitBtn = queryButtonIn(container, entry.id, 'button.ui-xcc__action')
    act(() => {
      submitBtn.click()
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'opt-0',
          kind: 'allow_once',
          questions: [
            {
              question: 'Which environment should receive this build?',
              answered: true,
              answer: 'Staging',
            },
          ],
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('question card own answer with deviceName')
  })

  it('shows undo and records done for embedded ElicitationCard (form) with deviceName', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'form-1',
      title: 'MCP server form',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-form-1',
        elicitation: {
          kind: 'form',
          server: 'docs',
          message: 'Confirm release tag',
          fields: [
            {
              key: 'tag',
              title: 'Tag',
              type: 'text',
              required: false,
              default: 'v1.0.0',
            },
          ],
        },
        options: [
          { id: 'accept', name: 'Submit', kind: 'allow_once' },
          { id: 'decline', name: 'Decline', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    }
    seedEntry(entry)
    const { container } = await renderOverview()

    const submitBtn = queryButtonIn(container, entry.id, '.ui-apc__btn--primary')
    act(() => {
      submitBtn.click()
    })

    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'accept',
          kind: 'allow_once',
          device: { id: 'remote-mac', name: 'Office Mac' },
        },
      })
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)
    guard.expectNoCrash('elicitation form card own answer with deviceName')
  })

  it('records both items in Resolved when answering two back-to-back and the first RPC returns last', async () => {
    const first = makePermissionEntry('tool-first', 'req-first', 'echo first')
    const second = makePermissionEntry('tool-second', 'req-second', 'echo second')
    seedEntries([first, second], {
      [first.id]: NOW - 1_000,
      [second.id]: NOW - 2_000,
    })
    const { container } = await renderOverview()

    // Answer the first item; its list removal arrives before permissions.respond resolves.
    const firstAllow = queryButtonIn(container, first.id, '[data-ov-primary]')
    act(() => {
      firstAllow.click()
    })
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(rpcsOf('permissions.respond')[0]?.params.requestId).toBe('req-first')

    act(() => {
      updateEntriesInStores(
        {
          ...first,
          status: 'completed',
          permission: null,
          permissionResult: {
            optionId: 'allow-once',
            kind: 'allow_once',
            device: { id: 'web-1', name: 'Safari on Mac' },
          },
        },
        [second],
        { [second.id]: NOW - 2_000 },
      )
    })
    await flushRender()

    // First item waits for its RPC while Overview advances to the second item.
    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)

    const secondAllow = queryButtonIn(container, second.id, '[data-ov-primary]')
    act(() => {
      secondAllow.click()
    })
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    expect(rpcsOf('permissions.respond')[1]?.params.requestId).toBe('req-second')

    // Second RPC resolves and leaves the list first -> recorded and shown in the undo bar.
    await act(async () => {
      rpcsOf('permissions.respond')[1]?.resolve({})
      await Promise.resolve()
    })
    act(() => {
      updateEntriesInStores(
        {
          ...second,
          status: 'completed',
          permission: null,
          permissionResult: {
            optionId: 'allow-once',
            kind: 'allow_once',
            device: { id: 'web-1', name: 'Safari on Mac' },
          },
        },
        [],
      )
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(true)
    expect(container.querySelector('.k-ov-detail-title')?.textContent).toBe('echo second')
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(1)

    // First RPC finally resolves later -> also recorded in Resolved without replacing the undo bar.
    await act(async () => {
      rpcsOf('permissions.respond')[0]?.resolve({})
      await Promise.resolve()
    })
    await flushRender()

    const doneTitles = useOverviewUiStore.getState().recentDoneBlocking.map((entry) => entry.title)
    expect(doneTitles).toHaveLength(2)
    expect(doneTitles).toEqual(expect.arrayContaining(['echo first', 'echo second']))
    expect(hasUndoBanner(container)).toBe(true)
    expect(container.querySelector('.k-ov-detail-title')?.textContent).toBe('echo second')

    act(() => {
      vi.advanceTimersByTime(1_200)
    })
    expect(hasUndoBanner(container)).toBe(false)
    guard.expectNoCrash('two consecutive answers with late first RPC')
  })

  it('stays quiet when an item leaves the list and 8s pass without an RPC reply', async () => {
    const entry = makePermissionEntry('tool-timeout', 'req-timeout', 'echo slow')
    seedEntry(entry)
    const { container } = await renderOverview()

    const allowBtn = queryButtonIn(container, entry.id, '[data-ov-primary]')
    act(() => {
      allowBtn.click()
    })
    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    act(() => {
      settleEntryInStores({
        ...entry,
        status: 'completed',
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'phone-1', name: 'iPhone' },
        },
      })
    })
    await flushRender()

    act(() => {
      vi.advanceTimersByTime(7_999)
    })
    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)

    act(() => {
      vi.advanceTimersByTime(1)
    })
    await flushRender()

    expect(hasUndoBanner(container)).toBe(false)
    expect(useOverviewUiStore.getState().recentDoneBlocking).toHaveLength(0)
    guard.expectNoCrash('list removal timed out without RPC reply')
  })
})
