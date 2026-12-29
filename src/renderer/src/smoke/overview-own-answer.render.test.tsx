import { readFileSync } from 'node:fs'
import { act, cleanup, render } from '@testing-library/react'
import { createRef } from 'react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALREADY_ANSWERED, type SessionSummary } from '@shared/agent-host'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { PortRequestError } from '@shared/port-rpc'
import type {
  AgentId,
  BotChangeEntry,
  BotChannelReplyEntry,
  BotSshAccessEntry,
  BotWorkRequestEntry,
  DecisionEntry,
  ProjectHooksEntry,
  ProjectMcpEntry,
  SshAccessEntry,
  SshExecEntry,
  ThreadEntry,
  ToolEntry,
} from '@shared/thread'
import type { BotRequest } from '@shared/bots'
import type { TaskSummary, WorkflowSuggestion } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { HomeAgentMessageBody } from '@renderer/features/overview/home-agent-message'
import OverviewPage from '@renderer/features/overview/overview-page'
import { ReminderDetail } from '@renderer/features/overview/reminders'
import {
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/overview/use-inbox-requests'
import { useOverviewUiStore } from '@renderer/features/overview/use-overview'
import { SuggestionCard } from '@renderer/features/session/entries/suggestion-card'
import { firstWaiting, pressWaitingCard } from '@renderer/features/session/waiting-card'
import { applyLanguage } from '@renderer/lib/i18n'
import { formatShortcut, isMac } from '@renderer/lib/platform'
import {
  getProtectedOverlayRoots,
  queryProtectedControlInContainer,
  queryProtectedEntryControl,
} from '@renderer/lib/protected-surface'
import { PROTECTED_SUPPRESSED_ATTR } from '@renderer/lib/protected-surface-core'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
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
  useTasksStore.setState({ summaries: {}, hosts: {} })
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

it('wraps long workflow step names and shows every assignment before approval', async () => {
  const long = 'x'.repeat(180)
  const steps = ['build', 'review']
  seedEntry({
    kind: 'settings_change',
    id: 'assign',
    asked: true,
    expiresAt: NOW + 60_000,
    outcome: null,
    after: null,
    items: steps.map((stepId) => ({
      id: `workflow-step:release/${stepId}`,
      workflowStep: { workflowId: 'release', stepId, hash: 'revision' },
      place: 'Release\u200b',
      name: `${long}\u202e${stepId}`,
      from: { value: null, text: 'Auto' },
      to: { value: stepId, text: `Agent · ${long}\u200b${stepId} · High` },
      section: 'workflows' as const,
      item: null,
      row: 'workflow-auto',
      warning: stepId === 'review' ? 'Running\u200b tasks' : undefined,
    })),
  })
  const style = document.createElement('style')
  style.setAttribute('data-kettu-sheet', 'overview-test')
  const readAsset = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  style.textContent = readAsset('../features/overview/overview.css')
  document.head.append(style)
  try {
    const { container } = await renderOverview()
    const title = container.querySelector<HTMLElement>('.k-ov-detail-title')!
    expect(title.textContent).toBe(`${long}[U+202E]build, ${long}[U+202E]review`)
    const card = queryInTree<HTMLElement>(container, '.ks-settings-card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    const rows = card.querySelectorAll('.ks-settings-rows li')
    expect(rows).toHaveLength(2)
    for (const [index, step] of steps.entries()) {
      const row = rows[index]!
      expect(row.textContent).toContain(`Release[U+200B] › ${long}[U+202E]${step}`)
      expect(row.querySelector('del')?.textContent).toBe('Auto')
      expect(row.querySelector('ins')?.textContent).toBe(`Agent · ${long}[U+200B]${step} · High`)
    }
    expect(card.querySelector('.ks-settings-rows__warn')?.textContent?.trim()).toBe(
      'Running[U+200B] tasks',
    )
    expect(getComputedStyle(title).overflowWrap).toBe('anywhere')
  } finally {
    style.remove()
  }
})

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
    expect(queryInTree(container, '.k-ov-inline-error')?.textContent).toContain('Network down')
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

describe('Overview review keyboard shortcuts across all six card kinds', () => {
  const MOD_ENTER: KeyboardEventInit = isMac
    ? { key: 'Enter', metaKey: true }
    : { key: 'Enter', ctrlKey: true }

  function pressKey(init: KeyboardEventInit) {
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
    })
  }

  function makeBotDeliveryRequest(id = 'bot-req-1'): BotRequest {
    return {
      id,
      botId: 'bot-1',
      title: 'Add docs section',
      status: 'delivered',
      sessionId: null,
      targetHostId: null,
      projectPath: PROJECT_PATH,
      projectName: 'app',
      branch: 'feat/docs',
      createdAt: NOW - 10_000,
      updatedAt: NOW - 2_000,
      startedAt: NOW - 9_000,
      endedAt: NOW - 2_000,
      archivedAt: null,
      delivery: {
        summary: 'Added API documentation',
        checks: [{ name: 'typecheck', ok: true }],
        checksMs: 1200,
        steps: [],
        rule: null,
        base: 'dev',
        files: 2,
        added: 40,
        removed: 5,
        reportedAt: NOW - 2_000,
      },
    } as unknown as BotRequest
  }

  function seedBotDelivery(req: BotRequest): void {
    useSessionsStore.getState().setAll([])
    useSessionsStore.setState({ loaded: true, error: null })
    useBotsStore.setState({ requestsById: { [req.id]: req } })
  }

  function makePlanEntry(id = 'plan-1', requestId = 'req-plan-1'): ToolEntry {
    return {
      kind: 'tool',
      id,
      title: 'Implementation plan',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId,
        risk: 'safe',
        plan: { markdown: '# Plan\n\n- Step 1', previous: null },
        options: [
          { id: 'exit-plan-auto', name: 'Approve plan', kind: 'allow_once', preferred: true },
          { id: 'keep-planning', name: 'Request changes', kind: 'reject_once', note: true },
        ],
      },
      permissionResult: null,
    }
  }

  function makeWaitingTask(id = 'task-wait-1'): TaskSummary {
    return {
      id,
      projectPath: PROJECT_PATH,
      title: 'Release verification',
      workflowName: 'Release check',
      status: 'running',
      needsYou: true,
      needKinds: ['stuck'],
      error: false,
      running: false,
      archivedAt: null,
      unread: true,
      createdAt: NOW - 30_000,
      updatedAt: NOW - 3_000,
      at: 1,
      steps: [
        {
          id: 'step-1',
          name: 'Review build',
          state: 'error',
          rounds: 1,
          agentId: AGENT_ID,
          sessionId: null,
          startedAt: NOW - 20_000,
          endedAt: NOW - 3_000,
        },
      ],
    } as unknown as TaskSummary
  }

  it.each([
    { label: 'Enter', init: { key: 'Enter' }, expectedAction: 'merge' },
    { label: 'Mod+Enter', init: MOD_ENTER, expectedAction: 'merge' },
    { label: 'Esc', init: { key: 'Escape' }, expectedAction: 'discard' },
  ])(
    'handles $label on NativeBotDeliveryDetail without fake data-entry-id',
    async ({ init, expectedAction }) => {
      seedBotDelivery(makeBotDeliveryRequest('bot-req-key'))
      const { container } = await renderOverview()
      expect(container.querySelector('.k-ov-stage-shell')?.hasAttribute('data-entry-id')).toBe(
        false,
      )

      pressKey(init)
      await flushRender()

      const calls = rpcsOf('bots.deliveryAction')
      expect(calls).toHaveLength(1)
      expect(calls[0]?.params).toMatchObject({
        requestId: 'bot-req-key',
        action: expectedAction,
      })
      guard.expectNoCrash(`bot delivery ${expectedAction}`)
    },
  )

  it.each([
    { label: 'Enter', init: { key: 'Enter' }, expectedAnswer: 'start' },
    { label: 'Mod+Enter', init: MOD_ENTER, expectedAnswer: 'start' },
    { label: 'Esc', init: { key: 'Escape' }, expectedAnswer: 'decline' },
  ])(
    'handles $label on HomeBlockingSuggestionBody without fake data-entry-id',
    async ({ init, expectedAnswer }) => {
      seedSuggestion(makeSuggestion('wfs-key'))
      const { container } = await renderOverview()
      expect(container.querySelector('.k-ov-stage-shell')?.hasAttribute('data-entry-id')).toBe(
        false,
      )

      pressKey(init)
      await flushRender()

      const calls = rpcsOf('workflows.answerSuggestion')
      expect(calls).toHaveLength(1)
      expect(calls[0]?.params).toMatchObject({
        id: 'wfs-key',
        answer: expectedAnswer,
      })
      guard.expectNoCrash(`workflow suggestion ${expectedAnswer}`)
    },
  )

  it.each([
    { label: 'Enter', init: { key: 'Enter' }, expectedOption: 'allow-once' },
    { label: 'Mod+Enter', init: MOD_ENTER, expectedOption: 'allow-once' },
    { label: 'Esc', init: { key: 'Escape' }, expectedOption: 'reject-once' },
  ])('handles $label on permission card', async ({ init, expectedOption }) => {
    seedEntry(makePermissionEntry('perm-key', 'req-perm-key', 'git status'))
    await renderOverview()

    pressKey(init)
    await flushRender()

    const calls = rpcsOf('permissions.respond')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.params).toMatchObject({
      requestId: 'req-perm-key',
      optionId: expectedOption,
    })
    guard.expectNoCrash(`permission ${expectedOption}`)
  })

  it('keeps bare Enter blocked on destructive permission while Mod+Enter and Esc work', async () => {
    const destructive: ToolEntry = {
      ...makePermissionEntry('dest-key', 'req-dest-key', 'rm -rf /tmp/demo'),
      permission: {
        requestId: 'req-dest-key',
        risk: 'destructive',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    seedEntry(destructive)
    await renderOverview()

    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    pressKey(MOD_ENTER)
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(rpcsOf('permissions.respond')[0]?.params).toMatchObject({
      requestId: 'req-dest-key',
      optionId: 'allow-once',
    })

    cleanup()
    pendingRpcs = []
    seedEntry(destructive)
    await renderOverview()
    pressKey({ key: 'Escape' })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(rpcsOf('permissions.respond')[0]?.params).toMatchObject({
      requestId: 'req-dest-key',
      optionId: 'reject-once',
    })
    guard.expectNoCrash('destructive permission shortcuts')
  })

  it.each([
    { label: 'Enter', init: { key: 'Enter' }, expectedOption: 'exit-plan-auto' },
    { label: 'Mod+Enter', init: MOD_ENTER, expectedOption: 'exit-plan-auto' },
    { label: 'Esc', init: { key: 'Escape' }, expectedOption: 'keep-planning' },
  ])('handles $label on plan card', async ({ init, expectedOption }) => {
    seedEntry(makePlanEntry('plan-key', 'req-plan-key'))
    await renderOverview()

    pressKey(init)
    await flushRender()

    const calls = rpcsOf('permissions.respond')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.params).toMatchObject({
      requestId: 'req-plan-key',
      optionId: expectedOption,
    })
    guard.expectNoCrash(`plan ${expectedOption}`)
  })

  it.each([
    { label: 'Enter', init: { key: 'Enter' }, opens: true },
    { label: 'Mod+Enter', init: MOD_ENTER, opens: true },
    { label: 'Esc', init: { key: 'Escape' }, opens: false },
  ])('handles $label on task card', async ({ init, opens }) => {
    const task = makeWaitingTask('task-key')
    useSessionsStore.getState().setAll([])
    useSessionsStore.setState({ loaded: true, error: null })
    useTasksStore.setState({ summaries: { [task.id]: task }, hosts: { [task.id]: null } })
    await renderOverview()

    pressKey(init)
    await flushRender()

    if (opens) {
      expect(useViewStore.getState().main).toMatchObject({ kind: 'task', taskId: 'task-key' })
    } else {
      expect(useViewStore.getState().main).toEqual({ kind: 'overview' })
    }
    guard.expectNoCrash(`task ${init.key}`)
  })

  it.each([
    { label: 'Enter', init: { key: 'Enter' }, sendsAllow: true },
    { label: 'Mod+Enter', init: MOD_ENTER, sendsAllow: true },
    { label: 'Esc', init: { key: 'Escape' }, sendsAllow: false },
  ])('handles $label on batch card', async ({ init, sendsAllow }) => {
    const safe1: ToolEntry = {
      ...makePermissionEntry('safe-1', 'req-safe-1', 'git status'),
      permission: {
        requestId: 'req-safe-1',
        risk: 'safe',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    const safe2: ToolEntry = {
      ...makePermissionEntry('safe-2', 'req-safe-2', 'ls -la'),
      permission: {
        requestId: 'req-safe-2',
        risk: 'safe',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    seedEntries([safe1, safe2])
    const { container } = await renderOverview()

    const selectAllBtn = container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!
    expect(selectAllBtn).not.toBeNull()
    act(() => {
      selectAllBtn.click()
    })
    await flushRender()
    expect(queryInTree(container, '.k-ov-batch-list')).not.toBeNull()

    pressKey(init)
    await flushRender()

    if (sendsAllow) {
      const calls = rpcsOf('permissions.respond')
      expect(calls).toHaveLength(2)
      expect(calls.map((c) => c.params.optionId)).toEqual(['allow-once', 'allow-once'])
    } else {
      expect(rpcsOf('permissions.respond')).toHaveLength(0)
      expect(queryInTree(container, '.k-ov-batch-list')).toBeNull()
    }
    guard.expectNoCrash(`batch ${init.key}`)
  })

  it('skips inert and suppressed placeholders in queryProtectedControlInContainer', async () => {
    seedBotDelivery(makeBotDeliveryRequest('bot-req-inert'))
    const { container } = await renderOverview()
    const detail = container.querySelector<HTMLElement>('.k-ov-stage')!
    expect(queryProtectedControlInContainer(detail, '[data-ov-primary]')).not.toBeNull()

    detail.setAttribute('inert', '')
    expect(queryProtectedControlInContainer(detail, '[data-ov-primary]')).toBeNull()
    detail.removeAttribute('inert')

    detail.setAttribute(PROTECTED_SUPPRESSED_ATTR, '')
    expect(queryProtectedControlInContainer(detail, '[data-ov-primary]')).toBeNull()
    detail.removeAttribute(PROTECTED_SUPPRESSED_ATTR)
    expect(queryProtectedControlInContainer(detail, '[data-ov-primary]')).not.toBeNull()
  })

  it('shows Enter keycap on bare-Enter Overview buttons and Mod+Enter only on destructive permission', async () => {
    // Ordinary permission -> ↵
    seedEntry(makePermissionEntry('kbd-perm-safe', 'req-kbd-safe', 'git status'))
    let view = await renderOverview()
    expect(
      queryButtonIn(view.container, 'kbd-perm-safe', '[data-ov-primary]').querySelector('.k-ov-kbd')
        ?.textContent,
    ).toBe('↵')
    view.unmount()

    // Destructive permission -> Mod+Enter
    seedEntry({
      ...makePermissionEntry('kbd-perm-dest', 'req-kbd-dest', 'rm -rf /tmp/x'),
      permission: {
        requestId: 'req-kbd-dest',
        risk: 'destructive',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    })
    view = await renderOverview()
    expect(
      queryButtonIn(view.container, 'kbd-perm-dest', '[data-ov-primary]').querySelector('.k-ov-kbd')
        ?.textContent,
    ).toBe(formatShortcut('Mod+Enter'))
    view.unmount()

    // Plan -> ↵
    seedEntry(makePlanEntry('kbd-plan', 'req-kbd-plan'))
    view = await renderOverview()
    expect(
      queryButtonIn(view.container, 'kbd-plan', '[data-ov-primary]').querySelector('.k-ov-kbd')
        ?.textContent,
    ).toBe('↵')
    view.unmount()

    // Bot delivery -> ↵
    seedBotDelivery(makeBotDeliveryRequest('kbd-bot-dl'))
    view = await renderOverview()
    expect(
      queryInTree<HTMLButtonElement>(view.container, '[data-ov-primary]')?.querySelector(
        '.k-ov-kbd',
      )?.textContent,
    ).toBe('↵')
    view.unmount()

    // Task -> ↵
    const task = makeWaitingTask('kbd-task')
    useSessionsStore.getState().setAll([])
    useSessionsStore.setState({ loaded: true, error: null })
    useBotsStore.setState({ byId: {}, requestsById: {} })
    useTasksStore.setState({ summaries: { [task.id]: task }, hosts: { [task.id]: null } })
    view = await renderOverview()
    expect(
      queryInTree<HTMLButtonElement>(view.container, '[data-ov-primary]')?.querySelector(
        '.k-ov-kbd',
      )?.textContent,
    ).toBe('↵')
    view.unmount()

    // Batch -> ↵
    useTasksStore.setState({ summaries: {}, hosts: {} })
    const safe1: ToolEntry = {
      ...makePermissionEntry('kbd-b1', 'req-kbd-b1', 'git status'),
      permission: {
        requestId: 'req-kbd-b1',
        risk: 'safe',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    const safe2: ToolEntry = {
      ...makePermissionEntry('kbd-b2', 'req-kbd-b2', 'ls -la'),
      permission: {
        requestId: 'req-kbd-b2',
        risk: 'safe',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    seedEntries([safe1, safe2])
    view = await renderOverview()
    act(() => {
      view.container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click()
    })
    await flushRender()
    expect(
      queryInTree<HTMLButtonElement>(view.container, '[data-ov-primary]')?.querySelector(
        '.k-ov-kbd',
      )?.textContent,
    ).toBe('↵')
    guard.expectNoCrash('overview accurate keycaps')
  })
})

describe('Overview bare Enter guard for confirmKey="mod-enter" cards', () => {
  const MOD_ENTER: KeyboardEventInit = isMac
    ? { key: 'Enter', metaKey: true }
    : { key: 'Enter', ctrlKey: true }

  function pressKey(init: KeyboardEventInit) {
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
    })
  }

  function makeProjectHooksEntry(id = 'phooks-1'): ProjectHooksEntry {
    return {
      kind: 'project_hooks',
      id,
      hooks: [{ event: 'PreToolUse', target: './guard.sh' }],
      decision: null,
      after: null,
    }
  }

  it('blocks bare Enter on project_mcp and accepts Mod+Enter', async () => {
    seedEntry(makeProjectMcpEntry('mcp-mod-key'))
    await renderOverview()
    const btn = queryProtectedEntryControl('mcp-mod-key', '.ui-prc__btn--primary')
    expect(btn?.getAttribute('data-confirm-key')).toBe('mod-enter')
    expect(btn?.querySelector('.ui-prc__kbd')?.textContent).toMatch(/^(⌘↵|Ctrl ↵)$/)

    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('sessions.answerProjectMcp')).toHaveLength(0)

    pressKey(MOD_ENTER)
    await flushRender()
    expect(rpcsOf('sessions.answerProjectMcp')).toHaveLength(1)
    guard.expectNoCrash('project_mcp mod-enter guard')
  })

  it('blocks bare Enter on project_hooks and accepts Mod+Enter', async () => {
    seedEntry(makeProjectHooksEntry('hooks-mod-key'))
    await renderOverview()
    const btn = queryProtectedEntryControl('hooks-mod-key', '.ui-prc__btn--primary')
    expect(btn?.getAttribute('data-confirm-key')).toBe('mod-enter')
    expect(btn?.querySelector('.ui-prc__kbd')?.textContent).toMatch(/^(⌘↵|Ctrl ↵)$/)

    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('sessions.answerProjectHooks')).toHaveLength(0)

    pressKey(MOD_ENTER)
    await flushRender()
    expect(rpcsOf('sessions.answerProjectHooks')).toHaveLength(1)
    guard.expectNoCrash('project_hooks mod-enter guard')
  })

  it('enforces button-shown confirm key across production SSH access, risky/prod SSH exec, canary rollout, and Bot change cards', async () => {
    const prodSshAccess: SshAccessEntry = {
      kind: 'ssh_access',
      id: 'ov-ssh-access-prod',
      targets: [
        {
          id: 'srv-prod-1',
          alias: 'prod-1',
          endpoint: 'deploy@prod-1.example.com',
          tier: 'production',
        },
      ],
      requestedLevel: 'exec',
      reason: 'Inspect service',
      defaultDurationMinutes: 15,
      expiresAt: NOW + 60_000,
      outcome: null,
      after: null,
    }
    seedEntry(prodSshAccess)
    await renderOverview()
    const sshAccessBtn = queryProtectedEntryControl(prodSshAccess.id, '[data-answer-enter]')
    expect(sshAccessBtn?.getAttribute('data-confirm-key')).toBe('mod-enter')
    expect(sshAccessBtn?.querySelector('kbd')?.textContent).toBe(formatShortcut('Mod+Enter'))
    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('sessions.answerSshAccess')).toHaveLength(0)
    pressKey(MOD_ENTER)
    await flushRender()
    expect(rpcsOf('sessions.answerSshAccess')).toHaveLength(1)
    cleanup()
    pendingRpcs = []

    const devSshAccess: SshAccessEntry = {
      ...prodSshAccess,
      id: 'ov-ssh-access-dev',
      targets: [
        {
          id: 'srv-dev-1',
          alias: 'dev-1',
          endpoint: 'deploy@dev-1.example.com',
          tier: 'standard',
        },
      ],
    }
    seedEntry(devSshAccess)
    await renderOverview()
    const devSshBtn = queryProtectedEntryControl(devSshAccess.id, '[data-answer-enter]')
    expect(devSshBtn?.getAttribute('data-confirm-key')).toBeNull()
    expect(devSshBtn?.querySelector('kbd')?.textContent).toBe('↵')
    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('sessions.answerSshAccess')).toHaveLength(1)
    cleanup()
    pendingRpcs = []

    const riskySshExec: SshExecEntry = {
      kind: 'ssh_exec',
      id: 'ov-ssh-exec-prod',
      targets: [
        {
          id: 'srv-prod-1',
          alias: 'prod-1',
          endpoint: 'deploy@prod-1.example.com',
          tier: 'production',
        },
      ],
      command: 'systemctl restart api',
      hasProduction: true,
      highRiskMatches: [{ id: 'restart', label: 'Service restart' }],
      defaultCanary: false,
      canaryTargetAlias: 'prod-1',
      fullAccessOverride: false,
      expiresAt: NOW + 60_000,
      phase: 'pending_exec',
      outcome: null,
      after: null,
    }
    seedEntry(riskySshExec)
    await renderOverview()
    const sshExecBtn = queryProtectedEntryControl(riskySshExec.id, '[data-answer-enter]')
    expect(sshExecBtn?.getAttribute('data-confirm-key')).toBe('mod-enter')
    expect(sshExecBtn?.querySelector('kbd')?.textContent).toBe(formatShortcut('Mod+Enter'))
    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('sessions.answerSshExec')).toHaveLength(0)
    pressKey(MOD_ENTER)
    await flushRender()
    expect(rpcsOf('sessions.answerSshExec')).toHaveLength(1)
    cleanup()
    pendingRpcs = []

    const canaryRollout: SshExecEntry = {
      kind: 'ssh_exec',
      id: 'ov-ssh-canary-prod',
      targets: [
        {
          id: 'srv-prod-1',
          alias: 'prod-1',
          endpoint: 'deploy@prod-1.example.com',
          tier: 'production',
        },
        {
          id: 'srv-prod-2',
          alias: 'prod-2',
          endpoint: 'deploy@prod-2.example.com',
          tier: 'production',
        },
      ],
      command: 'systemctl reload nginx',
      hasProduction: true,
      highRiskMatches: [],
      defaultCanary: true,
      canaryTargetAlias: 'prod-1',
      fullAccessOverride: false,
      expiresAt: NOW + 60_000,
      phase: 'pending_rollout',
      canaryResult: {
        serverId: 'srv-prod-1',
        alias: 'prod-1',
        status: 'ok',
        exitCode: 0,
        durationMs: 120,
        stdout: 'ok',
        stderr: '',
      },
      outcome: null,
      after: null,
    }
    seedEntry(canaryRollout)
    await renderOverview()
    const canaryBtn = queryProtectedEntryControl(canaryRollout.id, '[data-answer-enter]')
    expect(canaryBtn?.getAttribute('data-confirm-key')).toBe('mod-enter')
    expect(canaryBtn?.querySelector('kbd')?.textContent).toBe(formatShortcut('Mod+Enter'))
    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('sessions.answerSshRollout')).toHaveLength(0)
    pressKey(MOD_ENTER)
    await flushRender()
    expect(rpcsOf('sessions.answerSshRollout')).toHaveLength(1)
    cleanup()
    pendingRpcs = []

    const botFields: BotChangeEntry['bot'] = {
      name: 'Ops Bot',
      handle: 'ops-bot',
      description: 'Handles ops',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: AGENT_ID,
      model: null,
      effort: null,
      grants: [],
      targets: [],
      scope: { level: 'read', web: false },
      limits: {
        maxDaily: null,
        maxConcurrent: null,
        timeLimitMinutes: null,
        maxUnattendedRounds: null,
      },
    }

    const deleteBot: BotChangeEntry = {
      kind: 'bot_change',
      id: 'ov-bot-delete',
      action: 'delete',
      botId: 'bot-1',
      bot: botFields,
      before: null,
      sessions: 1,
      expiresAt: NOW + 60_000,
      outcome: null,
      after: null,
    }
    seedEntry(deleteBot)
    await renderOverview()
    const delBotBtn = queryProtectedEntryControl(deleteBot.id, '.ui-prc__btn--primary')
    expect(delBotBtn?.getAttribute('data-confirm-key')).toBe('mod-enter')
    expect(delBotBtn?.querySelector('.ui-prc__kbd')?.textContent).toMatch(/^(⌘↵|Ctrl ↵)$/)
    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('bots.answerChange')).toHaveLength(0)
    pressKey(MOD_ENTER)
    await flushRender()
    expect(rpcsOf('bots.answerChange')).toHaveLength(1)
    cleanup()
    pendingRpcs = []

    const updateBot: BotChangeEntry = {
      kind: 'bot_change',
      id: 'ov-bot-update',
      action: 'update',
      botId: 'bot-1',
      bot: { ...botFields, description: 'Updated ops' },
      before: botFields,
      sessions: 1,
      expiresAt: NOW + 60_000,
      outcome: null,
      after: null,
    }
    seedEntry(updateBot)
    await renderOverview()
    const updBotBtn = queryProtectedEntryControl(updateBot.id, '.ui-prc__btn--primary')
    expect(updBotBtn?.getAttribute('data-confirm-key')).toBeNull()
    expect(updBotBtn?.querySelector('.ui-prc__kbd')?.textContent).toBe('↵')
    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('bots.answerChange')).toHaveLength(1)
    guard.expectNoCrash('overview unified confirm-key guard')
  })

  it('still allows bare Enter on an ordinary permission card', async () => {
    seedEntry(makePermissionEntry('perm-plain-key', 'req-plain-key', 'git status'))
    await renderOverview()

    pressKey({ key: 'Enter' })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    guard.expectNoCrash('plain permission bare enter')
  })
})

describe('Overview batch review flow', () => {
  function seedTwoSafe() {
    const safe1: ToolEntry = {
      ...makePermissionEntry('narrow-safe-1', 'req-narrow-1', 'git status'),
      permission: {
        requestId: 'req-narrow-1',
        risk: 'safe',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    const safe2: ToolEntry = {
      ...makePermissionEntry('narrow-safe-2', 'req-narrow-2', 'ls -la'),
      permission: {
        requestId: 'req-narrow-2',
        risk: 'safe',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    seedEntries([safe1, safe2])
    return [safe1, safe2] as const
  }

  function replaceCommand(entry: ToolEntry): ToolEntry {
    return {
      ...entry,
      rawInput: 'pwd',
      permission: { ...entry.permission!, requestId: 'replacement', mustAsk: true },
    }
  }

  it.each([1200, 600])('keeps only unchanged requests in a batch at width %i', async (width) => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => width,
    })
    const [first, second] = seedTwoSafe()
    const { container } = await renderOverview()
    const enter = () => {
      act(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
    }
    act(() => container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click())
    await flushRender()
    if (width === 600) enter()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700)
    })
    act(() => seedEntries([replaceCommand(first), second]))
    await flushRender()
    enter()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)
    const list = queryInTree(container, '.k-ov-batch-list')
    expect(list?.textContent).toContain('ls -la')
    expect(list?.textContent).not.toContain('pwd')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700)
    })
    enter()
    await flushRender()
    expect(rpcsOf('permissions.respond').map((call) => call.params.requestId)).toEqual([
      'req-narrow-2',
    ])
    guard.expectNoCrash('batch changes during review')
  })

  it('rechecks the batch before sending and lets the user select the new request', async () => {
    const [first, second] = seedTwoSafe()
    const { container } = await renderOverview()
    const toggleFirst = () =>
      container.querySelector<HTMLElement>('.k-ov-q-row .k-ov-q-row__slot')!.click()
    act(toggleFirst)
    await flushRender()
    act(() => useOverviewUiStore.getState().setHostFilter('studio'))
    expect(container.querySelector('.k-ov-queue-batch')).toBeNull()
    act(() => useOverviewUiStore.getState().setHostFilter(null))
    expect(queryInTree(container, '.k-ov-batch-list')?.textContent).toContain('git status')
    act(() => {
      seedEntries([replaceCommand(first), second])
      // The store changed before the button from the last render was clicked.
      queryInTree<HTMLButtonElement>(container, '[data-ov-primary]')!.click()
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)
    expect(container.querySelector('.k-ov-queue-batch')).toBeNull()
    // A session that is not open has only the inbox snapshot.
    act(() => {
      useThreadsStore.setState({ replicas: {} })
    })
    act(toggleFirst)
    await flushRender()
    expect(queryInTree(container, '.k-ov-batch-list')?.textContent).toContain('pwd')
    act(() => queryInTree<HTMLButtonElement>(container, '[data-ov-primary]')!.click())
    await flushRender()
    expect(rpcsOf('permissions.respond').map((call) => call.params.requestId)).toEqual([
      'replacement',
    ])
    guard.expectNoCrash('batch reselected after a replacement')
  })

  it('shows Review in narrow batch bar to open detail, preserves selection on back, and returns to list on clear', async () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 600,
    })
    seedTwoSafe()
    const { container } = await renderOverview()

    // Select all safe items while staying on the list view.
    act(() => {
      container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click()
    })
    await flushRender()

    const bar = container.querySelector('.k-ov-queue-batch')
    expect(bar).not.toBeNull()
    expect(queryInTree(container, '.k-ov-batch-list')).toBeNull()
    // Queue bar must never allow approving without opening the review list.
    expect(bar?.textContent).not.toContain('Allow all once')

    const reviewBtn = [...(bar?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (btn) => btn.textContent?.trim() === 'Review',
    )
    expect(reviewBtn).toBeTruthy()

    // Clicking Review opens the batch confirmation list in detail view.
    act(() => {
      reviewBtn!.click()
    })
    await flushRender()
    expect(queryInTree(container, '.k-ov-batch-list')).not.toBeNull()
    expect(container.querySelector('.k-ov-queue-batch')).toBeNull()

    // Returning to the list keeps the batch selection intact.
    const backBtn = container.querySelector<HTMLButtonElement>('.k-ov-narrow-bar button')!
    expect(backBtn).not.toBeNull()
    act(() => {
      backBtn.click()
    })
    await flushRender()
    expect(container.querySelector('.k-ov-queue-batch')?.textContent).toContain('2')

    // Re-enter Review and clear selection -> returns to list with no batch bar.
    const reviewAgain = [
      ...(container.querySelectorAll<HTMLButtonElement>('.k-ov-queue-batch button') ?? []),
    ].find((btn) => btn.textContent?.trim() === 'Review')!
    act(() => {
      reviewAgain.click()
    })
    await flushRender()
    const clearBtn = [...getProtectedOverlayRoots()]
      .flatMap((root) => [...root.querySelectorAll<HTMLButtonElement>('button')])
      .find((btn) => btn.textContent?.includes('Clear selection'))!
    expect(clearBtn).toBeTruthy()
    act(() => {
      clearBtn.click()
    })
    await flushRender()

    expect(container.querySelector('.k-ov-q-group')).not.toBeNull()
    expect(container.querySelector('.k-ov-queue-batch')).toBeNull()
    expect(queryInTree(container, '.k-ov-batch-list')).toBeNull()
    guard.expectNoCrash('narrow batch review flow')
  })

  it('shows Chinese label in narrow batch bar and hides Review button in wide layout', async () => {
    // Wide layout (1200px): no Review button in queue batch bar.
    seedTwoSafe()
    const wide = await renderOverview()
    act(() => {
      wide.container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click()
    })
    await flushRender()
    const wideBtns = [
      ...wide.container.querySelectorAll<HTMLButtonElement>('.k-ov-queue-batch button'),
    ].map((btn) => btn.textContent?.trim())
    expect(wideBtns).not.toContain('Review')
    wide.unmount()

    // Narrow layout in Chinese shows "去确认".
    await applyLanguage('zh-CN')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 600,
    })
    seedTwoSafe()
    const narrowZh = await renderOverview()
    act(() => {
      narrowZh.container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click()
    })
    await flushRender()
    const zhBtns = [
      ...narrowZh.container.querySelectorAll<HTMLButtonElement>('.k-ov-queue-batch button'),
    ].map((btn) => btn.textContent?.trim())
    expect(zhBtns).toContain('去确认')
    guard.expectNoCrash('narrow batch zh-CN label and wide hide')
  })

  it('opens narrow batch review list on first Enter from blank focus, pauses briefly, then approves after pause', async () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 600,
    })
    seedTwoSafe()
    const { container } = await renderOverview()

    act(() => {
      container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click()
    })
    await flushRender()
    expect(queryInTree(container, '.k-ov-batch-list')).toBeNull()

    // First Enter from blank area opens the batch review list without approving.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(queryInTree(container, '.k-ov-batch-list')).not.toBeNull()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // Immediate second Enter during pause still does not approve.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // After the reveal pause, Enter approves the selected requests.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700)
    })
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    guard.expectNoCrash('narrow batch Enter opens review list first')
  })

  it('opens narrow batch review list on Mod+Enter from Select-all button, pauses briefly, then approves after pause', async () => {
    const modInit: KeyboardEventInit = isMac
      ? { key: 'Enter', metaKey: true }
      : { key: 'Enter', ctrlKey: true }
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 600,
    })
    seedTwoSafe()
    const { container } = await renderOverview()

    const selectAllBtn = container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!
    act(() => {
      selectAllBtn.click()
    })
    selectAllBtn.focus()
    await flushRender()

    act(() => {
      selectAllBtn.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...modInit }),
      )
    })
    await flushRender()
    expect(queryInTree(container, '.k-ov-batch-list')).not.toBeNull()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // Immediate second press still paused.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...modInit }),
      )
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(700)
    })
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...modInit }),
      )
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    guard.expectNoCrash('narrow batch Mod+Enter opens review list first')
  })

  it.each([
    ['bare Enter', { key: 'Enter' }],
    ['Mod+Enter', isMac ? { key: 'Enter', metaKey: true } : { key: 'Enter', ctrlKey: true }],
  ] as const)(
    'opens narrow batch review list on %s when focus is on a checked row, pauses 600ms, then approves both',
    async (label, keyInit) => {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        configurable: true,
        get: () => 600,
      })
      seedTwoSafe()
      const { container } = await renderOverview()

      // Check both rows via their checkboxes and leave focus on the second checked row.
      const rows = [...container.querySelectorAll<HTMLElement>('.k-ov-q-row')]
      expect(rows).toHaveLength(2)
      for (const row of rows) {
        act(() => {
          row.querySelector<HTMLElement>('.k-ov-q-row__slot')!.click()
        })
      }
      await flushRender()
      const secondRow = container.querySelectorAll<HTMLElement>('.k-ov-q-row')[1]!
      expect(secondRow.dataset.checked).toBe('true')
      secondRow.focus()

      // First press on checked row opens the batch list with both items kept and 0 RPCs.
      act(() => {
        secondRow.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...keyInit }),
        )
      })
      await flushRender()
      const batchList = queryInTree(container, '.k-ov-batch-list')
      expect(batchList, `${label} opens batch list`).not.toBeNull()
      expect(batchList?.querySelectorAll('.k-ov-batch-item')).toHaveLength(2)
      expect(rpcsOf('permissions.respond'), `${label} 1st press 0 RPCs`).toHaveLength(0)

      // Immediate second press during 600ms pause still sends 0 RPCs.
      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...keyInit }),
        )
      })
      await flushRender()
      expect(rpcsOf('permissions.respond'), `${label} 2nd press paused`).toHaveLength(0)

      // After 600ms pause, pressing again approves both checked items.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(700)
      })
      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...keyInit }),
        )
      })
      await flushRender()
      expect(rpcsOf('permissions.respond'), `${label} after pause approves 2`).toHaveLength(2)
      guard.expectNoCrash(`narrow batch ${label} from checked row`)
    },
  )

  it('keeps Space opening a checked row and routes wide-window Enter on a checked row to batch allow', async () => {
    // 1) Narrow window: Space on a checked row still opens that single row.
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 600,
    })
    seedTwoSafe()
    const narrowRender = await renderOverview()
    act(() => {
      narrowRender.container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click()
    })
    await flushRender()
    const row = narrowRender.container.querySelectorAll<HTMLElement>('.k-ov-q-row')[1]!
    row.focus()
    act(() => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    await flushRender()
    expect(queryInTree(narrowRender.container, '.k-ov-batch-list')).toBeNull()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // 2) Wide window: Enter on a checked row follows Allow all (both items).
    cleanup()
    pendingRpcs = []
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 1280,
    })
    seedTwoSafe()
    const wideRender = await renderOverview()
    act(() => {
      wideRender.container.querySelector<HTMLButtonElement>('.k-ov-q-group__act')!.click()
    })
    await flushRender()
    const wideRow = wideRender.container.querySelectorAll<HTMLElement>('.k-ov-q-row')[1]!
    wideRow.focus()
    act(() => {
      wideRow.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    guard.expectNoCrash('space opens row and wide enter allows batch')
  })

  it('pauses 600ms after opening a single row with Enter in narrow view so double-Enter does not approve', async () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 600,
    })
    seedTwoSafe()
    const { container } = await renderOverview()

    const firstRow = container.querySelector<HTMLElement>('.k-ov-q-row')!
    firstRow.focus()

    // First Enter opens the single detail view (0 RPCs).
    act(() => {
      firstRow.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(container.querySelector('.k-ov-q-row')).toBeNull()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // Immediate second Enter right after opening must NOT approve.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // After 600ms pause, Enter approves the opened item.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700)
    })
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    guard.expectNoCrash('narrow single row double-Enter pause')
  })
})

describe('Overview held Enter repeat guard', () => {
  function dispatchEnter(target: EventTarget, repeat: boolean, init: KeyboardEventInit = {}) {
    const ev = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      composed: true,
      repeat,
      ...init,
    })
    act(() => {
      target.dispatchEvent(ev)
      if (!ev.defaultPrevented && target instanceof HTMLButtonElement) {
        target.click()
      }
    })
    return ev
  }

  function makeFiveFilePermission(id = 'perm-5files', requestId = 'req-5files'): ToolEntry {
    return {
      kind: 'tool',
      id,
      title: 'Read files',
      toolKind: 'read',
      status: 'pending',
      locations: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map((name) => ({
        path: `${PROJECT_PATH}/${name}`,
      })),
      content: [],
      permission: {
        requestId,
        risk: 'safe',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    }
  }

  function makeEightHostSshExec(id = 'ov-ssh-8'): SshExecEntry {
    return {
      kind: 'ssh_exec',
      id,
      command: 'uptime',
      targets: Array.from({ length: 8 }, (_, i) => ({
        id: `srv-${i}`,
        alias: `srv-${i}`,
        endpoint: `ops@10.0.2.${i + 1}`,
        tier: 'standard',
      })),
      hasProduction: false,
      highRiskMatches: [],
      fullAccessOverride: false,
      defaultCanary: false,
      canaryTargetAlias: 'srv-0',
      expiresAt: null,
      phase: 'pending_exec',
      outcome: null,
      after: null,
    }
  }

  async function holdEnterForTwoSeconds(target: EventTarget, init: KeyboardEventInit = {}) {
    dispatchEnter(target, false, init)
    await flushRender()
    for (let ms = 100; ms <= 2000; ms += 100) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      dispatchEnter(target, true, init)
    }
    await flushRender()
  }

  it('holds Enter on permission card window listener for 2s to only expand, then approves on fresh press', async () => {
    seedEntry(makeFiveFilePermission())
    await renderOverview()

    await holdEnterForTwoSeconds(document.body)
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    dispatchEnter(document.body, false)
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    guard.expectNoCrash('overview permission window held enter')
  })

  it('holds Enter on permission card Allow button for 2s to only expand, then approves on fresh press', async () => {
    seedEntry(makeFiveFilePermission('perm-btn-hold', 'req-btn-hold'))
    const { container } = await renderOverview()
    const allowBtn = queryButtonIn(container, 'perm-btn-hold', '[data-ov-primary]')
    allowBtn.focus()
    await holdEnterForTwoSeconds(allowBtn)
    expect(rpcsOf('permissions.respond')).toHaveLength(0)
    dispatchEnter(allowBtn, false)
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    guard.expectNoCrash('overview permission button held enter')
  })

  it('holds Enter in permission card note input for 2s to only expand, then approves on fresh press', async () => {
    seedEntry(makeFiveFilePermission('perm-note-hold', 'req-note-hold'))
    const { container } = await renderOverview()
    const noteInput = queryInTree<HTMLInputElement>(container, '.k-ov-note-input')!
    expect(noteInput).not.toBeNull()
    noteInput.focus()
    await holdEnterForTwoSeconds(noteInput)
    expect(rpcsOf('permissions.respond')).toHaveLength(0)
    dispatchEnter(noteInput, false)
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    guard.expectNoCrash('overview permission note held enter')
  })

  it('holds Enter on SSH exec card (window listener and Run button) for 2s to only expand, then runs on fresh press', async () => {
    // Window listener
    seedEntry(makeEightHostSshExec('ov-ssh-win'))
    await renderOverview()
    await holdEnterForTwoSeconds(document.body)
    expect(rpcsOf('sessions.answerSshExec')).toHaveLength(0)
    dispatchEnter(document.body, false)
    await flushRender()
    expect(rpcsOf('sessions.answerSshExec')).toHaveLength(1)

    // Focused on Run button
    cleanup()
    pendingRpcs = []
    seedEntry(makeEightHostSshExec('ov-ssh-btn'))
    await renderOverview()
    const runBtn = queryProtectedEntryControl('ov-ssh-btn', '[data-answer-enter]')!
    expect(runBtn).not.toBeNull()
    runBtn.focus()
    await holdEnterForTwoSeconds(runBtn)
    expect(rpcsOf('sessions.answerSshExec')).toHaveLength(0)
    dispatchEnter(runBtn, false)
    await flushRender()
    expect(rpcsOf('sessions.answerSshExec')).toHaveLength(1)
    guard.expectNoCrash('overview ssh exec held enter')
  })

  it('never approves the next waiting card while Enter is held past the undo hold, while arrow keys still repeat', async () => {
    const first = makePermissionEntry('perm-q-1', 'req-q-1', 'git status')
    const second = makePermissionEntry('perm-q-2', 'req-q-2', 'ls -la')
    seedEntries([first, second], { 'perm-q-1': NOW - 2_000, 'perm-q-2': NOW - 4_000 })
    const { container } = await renderOverview()

    // Holding ArrowDown repeats navigation normally across cards.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowUp',
          bubbles: true,
          cancelable: true,
          repeat: true,
        }),
      )
    })
    await flushRender()

    // Press and hold Enter: approves first card, resolves RPC and advances queue after 1.2s hold.
    dispatchEnter(document.body, false)
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(rpcsOf('permissions.respond')[0]?.params).toMatchObject({ requestId: 'req-q-1' })

    const settledFirst: ToolEntry = {
      ...first,
      permission: null,
      permissionResult: { optionId: 'allow-once', kind: 'allow_once' },
    }
    await act(async () => {
      rpcsOf('permissions.respond')[0]!.resolve(undefined)
      updateEntriesInStores(settledFirst, [second], { 'perm-q-2': NOW - 2_000 })
      await Promise.resolve()
    })
    await flushRender()

    // Keep holding Enter for 2 seconds across the 1.2s undo hold: second card must NOT be answered.
    for (let ms = 100; ms <= 2000; ms += 100) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      dispatchEnter(document.body, true)
    }
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(queryButtonIn(container, 'perm-q-2', '[data-ov-primary]')).not.toBeNull()

    // Releasing and pressing Enter again approves the second card.
    dispatchEnter(document.body, false)
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    expect(rpcsOf('permissions.respond')[1]?.params).toMatchObject({ requestId: 'req-q-2' })
    guard.expectNoCrash('overview held enter never cascades to next card')
  })
  it('keeps Esc, Enter, and Mod+Enter working in Overview after toggling SshExecEntry canary checkbox while select stays isolated', async () => {
    const modInit: KeyboardEventInit = isMac
      ? { key: 'Enter', metaKey: true }
      : { key: 'Enter', ctrlKey: true }
    const makeEntry = (id: string): SshExecEntry => ({
      kind: 'ssh_exec',
      id,
      command: 'uptime',
      targets: [
        { id: 's1', alias: 'web-1', endpoint: 'ops@10.0.3.1', tier: 'standard' },
        { id: 's2', alias: 'web-2', endpoint: 'ops@10.0.3.2', tier: 'standard' },
      ],
      hasProduction: false,
      highRiskMatches: [],
      fullAccessOverride: false,
      defaultCanary: false,
      canaryTargetAlias: 'srv-0',
      expiresAt: null,
      phase: 'pending_exec',
      outcome: null,
      after: null,
    })

    for (const [id, init, decision] of [
      ['ov-canary-esc', { key: 'Escape' }, 'deny'],
      ['ov-canary-enter', { key: 'Enter' }, 'run'],
      ['ov-canary-mod', modInit, 'run'],
    ] as const) {
      cleanup()
      pendingRpcs = []
      seedEntry(makeEntry(id))
      await renderOverview()
      const checkbox = queryProtectedEntryControl(id, 'input[type="checkbox"]') as HTMLInputElement
      expect(checkbox).not.toBeNull()
      act(() => checkbox.click())
      checkbox.focus()
      await flushRender()
      expect(checkbox.checked).toBe(true)

      act(() => {
        checkbox.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            composed: true,
            ...init,
          }),
        )
      })
      await flushRender()
      expect(rpcsOf('sessions.answerSshExec')).toHaveLength(1)
      expect(rpcsOf('sessions.answerSshExec')[0]?.params).toMatchObject({ entryId: id, decision })
    }

    // Select dropdown remains typing-isolated in Overview.
    cleanup()
    pendingRpcs = []
    seedEntry(makeEntry('ov-canary-select'))
    await renderOverview()
    const cb = queryProtectedEntryControl(
      'ov-canary-select',
      'input[type="checkbox"]',
    ) as HTMLInputElement
    act(() => cb.click())
    await flushRender()
    const select = queryProtectedEntryControl('ov-canary-select', 'select') as HTMLSelectElement
    select.focus()
    act(() => {
      select.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      )
    })
    await flushRender()
    expect(rpcsOf('sessions.answerSshExec')).toHaveLength(0)
    guard.expectNoCrash('overview canary checkbox shortcuts')
  })
})

describe('Overview keycaps, ApprovalCard mod-enter guard, and BotSshAccessEntry prod guard', () => {
  const MOD_ENTER: KeyboardEventInit = isMac
    ? { key: 'Enter', metaKey: true }
    : { key: 'Enter', ctrlKey: true }

  it('requires Mod+Enter in Overview for ApprovalCard entries like BotChannelReplyEntry while WorkflowSuggestionCard keeps bare Enter', async () => {
    const replyEntry: BotChannelReplyEntry = {
      kind: 'bot_channel_reply',
      id: 'ov-bcr-mod',
      botId: 'bot-1',
      replyId: 'reply-mod-1',
      channelKey: 'telegram',
      channelTitle: 'Ops',
      chatTitle: 'Ops Group',
      sendAs: null,
      ask: null,
      body: 'Ready to deploy',
      state: 'waiting',
      after: null,
    }
    const answerSpy = vi.fn().mockResolvedValue(undefined)
    useBotsStore.setState((s) => ({ ...s, answerChannelReply: answerSpy }))
    seedEntry(replyEntry)
    await renderOverview()

    const approveBtn = queryProtectedEntryControl(replyEntry.id, '.ui-apc__approve')!
    expect(approveBtn.getAttribute('data-confirm-key')).toBe('mod-enter')

    // Bare Enter does NOT send channel reply.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(answerSpy).not.toHaveBeenCalled()

    // Mod+Enter sends channel reply.
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...MOD_ENTER }),
      )
    })
    await flushRender()
    expect(answerSpy).toHaveBeenCalledTimes(1)
    guard.expectNoCrash('overview ApprovalCard mod-enter guard')
  })

  it('requires Mod+Enter on BotSshAccessEntry for production exec requests while read-only allows bare Enter', async () => {
    const prodExec: BotSshAccessEntry = {
      kind: 'bot_ssh_access',
      id: 'ov-bot-ssh-prod-exec',
      botId: 'bot-1',
      botName: 'Ops Bot',
      serverId: 'srv-prod',
      alias: 'prod-api',
      endpoint: 'deploy@prod.example.com',
      production: true,
      current: 'none',
      level: 'exec',
      reason: 'Run migration',
      expiresAt: NOW + 60_000,
      outcome: null,
      after: null,
    }
    seedEntry(prodExec)
    await renderOverview()
    const prodBtn = queryProtectedEntryControl(prodExec.id, '.ui-prc__btn--primary')!
    expect(prodBtn.getAttribute('data-confirm-key')).toBe('mod-enter')

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('sessions.answerBotSshAccess')).toHaveLength(0)

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...MOD_ENTER }),
      )
    })
    await flushRender()
    expect(rpcsOf('sessions.answerBotSshAccess')).toHaveLength(1)

    // Production read-only still allows bare Enter.
    cleanup()
    pendingRpcs = []
    const prodRead: BotSshAccessEntry = {
      ...prodExec,
      id: 'ov-bot-ssh-prod-read',
      level: 'read',
    }
    seedEntry(prodRead)
    await renderOverview()
    const readBtn = queryProtectedEntryControl(prodRead.id, '.ui-prc__btn--primary')!
    expect(readBtn.getAttribute('data-confirm-key')).toBeNull()
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('sessions.answerBotSshAccess')).toHaveLength(1)
    guard.expectNoCrash('bot ssh access prod exec mod-enter guard')
  })

  it('blocks bare Enter when focus is on a mod-enter primary button in Overview while keeping Mod+Enter, mouse, Space, IME, deny, and normal buttons working', async () => {
    const pressFocusedBtn = (btn: HTMLButtonElement, init: KeyboardEventInit) => {
      btn.focus()
      const ev = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        composed: true,
        ...init,
      })
      act(() => {
        btn.dispatchEvent(ev)
        if (
          !ev.defaultPrevented &&
          !ev.isComposing &&
          ev.keyCode !== 229 &&
          !ev.metaKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          (ev.key === 'Enter' || ev.key === ' ')
        ) {
          btn.click()
        }
      })
      return ev
    }

    // 1) Destructive permission in Overview: focused primary button blocks bare Enter.
    const destPerm: ToolEntry = {
      ...makePermissionEntry('ov-focus-dest', 'req-focus-dest'),
      title: 'rm -rf /tmp/demo',
      rawInput: 'rm -rf /tmp/demo',
      permission: {
        requestId: 'req-focus-dest',
        risk: 'destructive',
        options: [
          { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
        ],
      },
    }
    seedEntry(destPerm)
    const r1 = await renderOverview()
    const destBtn = queryButtonIn(r1.container, destPerm.id, '[data-ov-primary]')
    expect(destBtn.getAttribute('data-confirm-key')).toBe('mod-enter')

    const bareEv = pressFocusedBtn(destBtn, { key: 'Enter' })
    await flushRender()
    expect(bareEv.defaultPrevented).toBe(true)
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // IME Enter on focused button is NOT prevented.
    const imeEv = pressFocusedBtn(destBtn, { key: 'Enter', isComposing: true })
    expect(imeEv.defaultPrevented).toBe(false)
    expect(rpcsOf('permissions.respond')).toHaveLength(0)

    // Mod+Enter sends once.
    pressFocusedBtn(destBtn, MOD_ENTER)
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    // Re-render for Space and Mouse and Deny checks.
    cleanup()
    pendingRpcs = []
    seedEntry(destPerm)
    const r2 = await renderOverview()
    const destBtn2 = queryButtonIn(r2.container, destPerm.id, '[data-ov-primary]')
    pressFocusedBtn(destBtn2, { key: ' ' })
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    cleanup()
    pendingRpcs = []
    seedEntry(destPerm)
    const r3 = await renderOverview()
    const destBtn3 = queryButtonIn(r3.container, destPerm.id, '[data-ov-primary]')
    act(() => destBtn3.click())
    await flushRender()
    expect(rpcsOf('permissions.respond')).toHaveLength(1)

    cleanup()
    pendingRpcs = []
    seedEntry(destPerm)
    const r4 = await renderOverview()
    const denyBtn = queryButtonIn(r4.container, destPerm.id, '[data-ov-secondary]')
    const denyEv = pressFocusedBtn(denyBtn, { key: 'Enter' })
    await flushRender()
    expect(denyEv.defaultPrevented).toBe(false)
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(rpcsOf('permissions.respond')[0]?.params).toMatchObject({ optionId: 'reject-once' })

    // 2) Production BotSshAccessEntry in Overview: focused primary button blocks bare Enter, Mod+Enter sends once.
    cleanup()
    pendingRpcs = []
    const prodBotSsh: BotSshAccessEntry = {
      kind: 'bot_ssh_access',
      id: 'ov-focus-bot-ssh',
      botId: 'bot-1',
      botName: 'Ops Bot',
      serverId: 'srv-prod',
      alias: 'prod-api',
      endpoint: 'deploy@prod.example.com',
      production: true,
      current: 'none',
      level: 'exec',
      reason: 'Run migration',
      expiresAt: NOW + 60_000,
      outcome: null,
      after: null,
    }
    seedEntry(prodBotSsh)
    await renderOverview()
    const botSshBtn = queryProtectedEntryControl(
      prodBotSsh.id,
      '.ui-prc__btn--primary',
    ) as HTMLButtonElement
    expect(botSshBtn.getAttribute('data-confirm-key')).toBe('mod-enter')
    const botBareEv = pressFocusedBtn(botSshBtn, { key: 'Enter' })
    await flushRender()
    expect(botBareEv.defaultPrevented).toBe(true)
    expect(rpcsOf('sessions.answerBotSshAccess')).toHaveLength(0)

    pressFocusedBtn(botSshBtn, MOD_ENTER)
    await flushRender()
    expect(rpcsOf('sessions.answerBotSshAccess')).toHaveLength(1)

    // 3) Non-destructive permission (no mod-enter attr): bare Enter on focused button still sends.
    cleanup()
    pendingRpcs = []
    const safePerm = makePermissionEntry('ov-focus-safe', 'req-focus-safe')
    seedEntry(safePerm)
    const r5 = await renderOverview()
    const safeBtn = queryButtonIn(r5.container, safePerm.id, '[data-ov-primary]')
    expect(safeBtn.getAttribute('data-confirm-key')).toBeNull()
    const safeEv = pressFocusedBtn(safeBtn, { key: 'Enter' })
    await flushRender()
    expect(safeEv.defaultPrevented).toBe(false)
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    guard.expectNoCrash('overview focused mod-enter button guard')
  })

  it.each([
    ['macOS', '⌘↵'],
    ['Windows', 'Ctrl ↵'],
  ])(
    'matches the session suggestion shortcut to the empty composer on %s',
    async (platform, cap) => {
      const original = Object.getOwnPropertyDescriptor(navigator, 'userAgentData')
      Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform } })
      try {
        const suggestion = makeSuggestion('wfs-abcdefghijkl')
        const entry: ToolEntry = {
          ...makePermissionEntry('e123'),
          permission: null,
          status: 'completed',
          title: 'mcp__kettu__suggest_workflow',
          structured: { suggestion: { id: suggestion.id } },
        }
        seedEntry(entry)
        seedSuggestion(suggestion)
        useViewStore.setState({ main: { kind: 'session', sessionId: SESSION_ID } })
        const { container } = render(
          <TooltipProvider>
            <div data-entry-id={entry.id}>
              <SuggestionCard sessionId={SESSION_ID} entry={entry} agent="Test" />
            </div>
          </TooltipProvider>,
        )
        await flushRender()
        const button = queryInTree<HTMLButtonElement>(container, '.ui-apc__approve')!
        expect(firstWaiting(SESSION_ID)).toBe(entry.id)
        expect(button.querySelector('kbd')?.textContent).toBe(cap)
        expect(button.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter Control+Enter')
        act(() => {
          pressWaitingCard(SESSION_ID, 'enter', false)
        })
        await flushRender()
        expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(0)
        act(() => {
          pressWaitingCard(SESSION_ID, 'confirm', false)
        })
        await flushRender()
        expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(1)
        expect(rpcsOf('workflows.answerSuggestion')[0]?.params).toMatchObject({
          id: suggestion.id,
          answer: 'start',
        })
      } finally {
        if (original) Object.defineProperty(navigator, 'userAgentData', original)
        else Reflect.deleteProperty(navigator, 'userAgentData')
      }
    },
  )

  it('syncs keycap and aria-keyshortcuts with confirmKey on WorkflowSuggestionCard, HomeAgentMessageBody, and ReminderDetail', async () => {
    // 1) WorkflowSuggestionCard (confirmKey="enter"): shows Enter keycap & aria-keyshortcuts and bare Enter starts it.
    const suggestion = makeSuggestion('wfs-keycap')
    seedSuggestion(suggestion)
    const ovSug = await renderOverview()
    const approveBtn = queryInTree<HTMLButtonElement>(ovSug.container, '.ui-apc__approve')!
    expect(approveBtn).not.toBeNull()
    expect(approveBtn.getAttribute('aria-keyshortcuts')).toBe('Enter')
    expect(approveBtn.hasAttribute('data-confirm-key')).toBe(false)
    expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(0)
    expect(approveBtn.querySelector('.ui-apc__kbd')?.textContent?.trim()).toBe('↵')
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flushRender()
    expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(1)
    expect(rpcsOf('workflows.answerSuggestion')[0]?.params).toMatchObject({
      id: suggestion.id,
      answer: 'start',
    })
    cleanup()

    // 2) HomeAgentMessageBody (approval and report/archive) shows bare Enter keycap.
    const baseMsg: AgentInboxItem = {
      id: 'msg-keycap-1',
      kind: 'report',
      renderKind: 'approval',
      status: 'open',
      unread: true,
      sessionId: SESSION_ID,
      agentId: AGENT_ID,
      projectPath: PROJECT_PATH,
      taskTitle: 'Approve draft',
      title: 'Approve draft',
      createdAt: NOW,
      updatedAt: NOW,
    }
    for (const renderKind of ['approval', 'report'] as const) {
      cleanup()
      const { container } = render(
        <TooltipProvider>
          <HomeAgentMessageBody
            item={{ ...baseMsg, id: `msg-${renderKind}`, renderKind }}
            header={<h2>Approve draft</h2>}
            draft={{ text: '' }}
            busy={false}
            replyRef={createRef()}
            onDraftChange={() => {}}
            onSend={() => {}}
            onDecline={() => {}}
            onArchive={() => {}}
            onLater={() => {}}
          />
        </TooltipProvider>,
      )
      await flushRender()
      const kbd = container.querySelector('[data-ov-primary] .k-ov-kbd')
      expect(kbd?.textContent?.trim(), `HomeAgentMessageBody ${renderKind}`).toBe('↵')
    }

    // 3) ReminderDetail shows bare Enter keycap on Open button.
    cleanup()
    const summary = useSessionsStore.getState().byId[SESSION_ID] ?? makeSessionSummary()
    const { container: remContainer } = render(
      <TooltipProvider>
        <ReminderDetail
          item={{
            key: `rem:${summary.id}`,
            hostId: null,
            summary,
            title: 'Check deploy',
            askedAt: NOW,
            reminder: {
              id: 'rem-1',
              sessionId: summary.id,
              at: NOW - 1_000,
              setAt: NOW - 60_000,
              updatedAt: NOW - 1_000,
              status: 'due',
              note: 'Check deploy logs',
            },
          }}
          header={<h2>Check deploy</h2>}
          contextChips={null}
          onLater={() => {}}
        />
      </TooltipProvider>,
    )
    await flushRender()
    const remKbd = remContainer.querySelector('[data-ov-primary] .k-ov-kbd')
    expect(remKbd?.textContent?.trim(), 'ReminderDetail open').toBe('↵')
    guard.expectNoCrash('suggestion, message, and reminder keycaps')
  })
})
