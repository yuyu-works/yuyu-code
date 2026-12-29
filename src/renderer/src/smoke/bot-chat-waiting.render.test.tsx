import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentsApi,
  HostMethod,
  HostParams,
  HostRequestParams,
  HostResult,
  SessionSummary,
} from '@shared/agent-host'
import type { BotChat, BotGrantAsk, BotRequest, BotView } from '@shared/bots'
import type {
  BotChannelReplyEntry,
  BotTargetAccessEntry,
  BotWorkRequestEntry,
  PendingPermission,
  ProjectMcpEntry,
  ToolEntry,
  ToolKind,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ChatWaitingRow } from '@renderer/features/bots/bot-task-rows'
import { botTaskLists, botTodayCount } from '@renderer/features/bots/bot-tasks'
import { entryToInboxItem, isEntryWaiting } from '@renderer/features/inbox/requests-model'
import { resetInboxRequestsStore } from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { BotList } from '@renderer/features/sidebar/bot-group'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useRevealStore } from '@renderer/stores/reveal'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { openOverview, useViewStore } from '@renderer/stores/view'
import { resetSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { mountGuard, seedStores, settle } from './fixtures'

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

function toolApprovalEntry(
  id: string,
  toolKind: ToolKind,
  title: string,
  rawInput?: string,
): ToolEntry {
  return {
    kind: 'tool',
    id,
    title,
    toolKind,
    status: 'pending',
    content: [],
    locations: [],
    rawInput,
    permission: permission(`req-${id}`),
    permissionResult: null,
  }
}

function escalatedWorkEntry(id: string, command: string): BotWorkRequestEntry {
  return {
    kind: 'bot_work_request',
    id,
    workSessionId: 'work-session-1',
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

function grantEntry(id: string): BotTargetAccessEntry {
  return {
    kind: 'bot_target_access',
    id,
    botId: BOT_ID,
    botName: 'Release Bot',
    botHandle: 'release-bot',
    hostId: null,
    hostName: 'This Mac',
    platform: 'darwin',
    online: true,
    alreadyAuthorizedHost: false,
    requestedProjectPath: '/Users/me/code/app',
    requestedProjectName: 'app',
    availableProjects: [],
    existingProjects: [],
    reason: 'Needs write access to cut a release tag',
    level: 'write',
    expiresAt: 10_000,
    outcome: null,
    after: null,
  }
}

function channelReplyEntry(id: string): BotChannelReplyEntry {
  return {
    kind: 'bot_channel_reply',
    id,
    botId: BOT_ID,
    replyId: 'reply-1',
    channelKey: 'feishu:release',
    channelTitle: 'Feishu',
    chatTitle: 'Release group',
    sendAs: 'Release Bot',
    ask: { senderLabel: 'Owner', text: 'Status?' },
    body: 'All checks passed.',
    state: 'waiting',
    after: null,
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
  resetInboxRequestsStore()
  resetSuggestionsStore()
  useBotsStore.setState({ requestsById: {} })
  useThreadsStore.setState({ replicas: {} })
})

function renderRow({
  bot = useBotsStore.getState().byId[BOT_ID]!,
  chat = makeChat(),
  summary = makeSummary(),
  waitingCount = 1,
  offline = null,
}: {
  bot?: BotView
  chat?: BotChat
  summary?: SessionSummary
  waitingCount?: number
  offline?: string | null
} = {}) {
  return (
    <TooltipProvider>
      <ChatWaitingRow
        bot={bot}
        chat={chat}
        summary={summary}
        waitingCount={waitingCount}
        now={3_000}
        offline={offline}
      />
    </TooltipProvider>
  )
}

describe('ChatWaitingRow', () => {
  it('opens the waiting Bot chat from both the sidebar and Overview', async () => {
    await settle()
    const summary = makeSummary({ title: 'Release thread', updatedAt: Date.now() })
    useSessionsStore.getState().setAll([summary])
    const { chatShown, byId } = useBotsStore.getState()
    const { expandedBots } = useViewStore.getState()
    const other = { ...makeChat('Planning'), id: 'other', kind: 'user' as const, sessionId: null }
    useBotsStore.setState({
      byId: { [BOT_ID]: { ...byId[BOT_ID]!, chats: [makeChat(), other] } },
      chatShown: { [BOT_ID]: other.id },
    })
    useViewStore.setState({ expandedBots: { [BOT_ID]: true } })
    useOverviewUiStore.getState().resetForTests()
    openOverview()
    installRequestsMock(async () => ({
      entries: [questionEntry('release', 'Publish the release?')],
      askedAt: { release: Date.now() },
      suggestions: [],
    }))
    const expectChat = () => {
      expect(useViewStore.getState().main).toMatchObject({ kind: 'bot', botId: BOT_ID })
      expect(useBotsStore.getState().chatShown[BOT_ID]).toBe('main')
    }
    try {
      const sidebar = render(
        <TooltipProvider>
          <BotList hostId={null} away={false} />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      const row = sidebar.container.querySelector(
        '.kettu-bot-subchat[data-row-title="Release thread"]',
      )!
      expect(row.querySelector('[data-status="waiting"]')).toBeTruthy()
      fireEvent.click(row)
      await settle()
      expectChat()
      sidebar.unmount()

      useBotsStore.getState().showChat(BOT_ID, other.id)
      openOverview()
      const overview = render(
        <TooltipProvider>
          <OverviewPage />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      const item = overview.container.querySelector('[data-overview-row="session:bot-main"]')!
      expect(item.querySelector('[data-s="wait"]')).toBeTruthy()
      expect(item.textContent).toContain('Release Bot')
      const tag = item.querySelector('.k-ov-tag')
      expect(tag?.textContent?.trim()).toBeTruthy()
      expect(tag?.querySelector('.k-ov-dot')).toBeNull()
      fireEvent.click(item)
      await settle()
      fireEvent.click(overview.container.querySelector('.k-ov-pane__open')!)
      await settle()
      expectChat()
    } finally {
      cleanup()
      useBotsStore.setState({ chatShown, byId })
      useViewStore.setState({ expandedBots })
      useOverviewUiStore.getState().resetForTests()
    }
  })

  it('leaves cancelled Bot work out of the count for today, as its list does', () => {
    const now = new Date(2026, 11, 23, 15).getTime()
    function request(id: string, overrides: Partial<BotRequest>): BotRequest {
      return {
        id,
        botId: BOT_ID,
        title: id,
        status: 'running',
        createdAt: now - 60_000,
        updatedAt: now,
        startedAt: now - 50_000,
        endedAt: null,
        archivedAt: null,
        ...overrides,
      } as BotRequest
    }
    const requests = [
      request('works', {}),
      request('done', { status: 'delivered', endedAt: now }),
      request('cancelled', { status: 'cancelled', endedAt: now }),
    ]
    expect(botTodayCount(botTaskLists(requests, now), now)).toBe(2)
  })

  it('shows the waiting question or command approval in English', async () => {
    const fullQuestion = 'Should we cut v0.2.15 now? Release notes are ready.'
    installRequestsMock(async () => ({
      entries: [questionEntry('q-en', fullQuestion)],
      askedAt: { 'q-en': 1_000 },
      suggestions: [],
    }))

    const questionView = render(renderRow(), guard.rootOptions)
    await settle()

    expect(questionView.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Should we cut v0.2.15 now?',
    )
    expect(questionView.container.querySelector('.kbp-it__t')?.getAttribute('title')).toBe(
      fullQuestion,
    )
    expect(questionView.container.querySelector('.kbp-it__d')?.textContent).toBe('Release thread')
    cleanup()
    resetInboxRequestsStore()

    const fullCommand = 'git fetch origin\ngit status'
    installRequestsMock(async () => ({
      entries: [toolApprovalEntry('cmd-en', 'execute', 'Bash', fullCommand)],
      askedAt: { 'cmd-en': 1_000 },
      suggestions: [],
    }))

    const commandView = render(renderRow(), guard.rootOptions)
    await settle()

    expect(commandView.container.querySelector('.kbp-it__t')?.textContent).toBe('git fetch origin')
    expect(commandView.container.querySelector('.kbp-it__t')?.getAttribute('title')).toBe(
      fullCommand,
    )
    expect(commandView.container.querySelector('.kbp-it__d')?.textContent).toBe('Release thread')
  })

  it('shows the waiting question or command approval in Chinese', async () => {
    applyLanguage('zh-CN')
    const fullQuestion = '现在要切 v0.2.15 发布分支吗？更新说明已经写好了。'
    installRequestsMock(async () => ({
      entries: [questionEntry('q-zh', fullQuestion)],
      askedAt: { 'q-zh': 1_000 },
      suggestions: [],
    }))

    const questionView = render(renderRow({ chat: makeChat('发布讨论') }), guard.rootOptions)
    await settle()

    expect(questionView.container.querySelector('.kbp-it__t')?.textContent).toBe(
      '现在要切 v0.2.15 发布分支吗？',
    )
    expect(questionView.container.querySelector('.kbp-it__t')?.getAttribute('title')).toBe(
      fullQuestion,
    )
    expect(questionView.container.querySelector('.kbp-it__d')?.textContent).toBe('发布讨论')
    cleanup()
    resetInboxRequestsStore()

    installRequestsMock(async () => ({
      entries: [toolApprovalEntry('cmd-zh', 'execute', 'Bash', 'pnpm test --filter release')],
      askedAt: { 'cmd-zh': 1_000 },
      suggestions: [],
    }))

    const commandView = render(renderRow({ chat: makeChat('发布讨论') }), guard.rootOptions)
    await settle()

    expect(commandView.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'pnpm test --filter release',
    )
    expect(commandView.container.querySelector('.kbp-it__d')?.textContent).toBe('发布讨论')
  })

  it('shows the earliest waiting item and remaining count when two items wait', async () => {
    const earliest = 'Keep the legacy fallback? Older hosts still need it.'
    const later = 'Publish the release notes? Draft is ready.'
    installRequestsMock(async () => ({
      entries: [questionEntry('q-later', later), questionEntry('q-early', earliest)],
      askedAt: { 'q-later': 2_000, 'q-early': 1_000 },
      suggestions: [],
    }))

    const view = render(
      renderRow({ summary: makeSummary({ permissionCount: 2 }), waitingCount: 2 }),
      guard.rootOptions,
    )
    await settle()

    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Keep the legacy fallback?',
    )
    expect(view.container.querySelector('.kbp-it__t')?.getAttribute('title')).toBe(earliest)
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe(
      '1 more waiting in this chat',
    )
    expect(view.container.querySelector('.kbp-it__m')?.textContent).toContain('Release thread')

    act(() => {
      applyLanguage('zh-CN')
    })
    await settle()

    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Keep the legacy fallback?',
    )
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe('还有 1 项待你处理')
  })

  it('excludes approvals that already have their own row', async () => {
    const escalatedRequest = {
      id: 'req-work-1',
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
      sessionId: 'work-session-1',
      status: 'waiting_user',
      escalatedSessionId: SESSION_ID,
      escalatedEntryId: 'work-card-1',
      summary: null,
      error: null,
      dedupKey: null,
      createdAt: 1_000,
      updatedAt: 1_500,
      startedAt: 1_000,
      endedAt: null,
      archivedAt: null,
    } as BotRequest

    useBotsStore.setState({ requestsById: { [escalatedRequest.id]: escalatedRequest } })
    const grantAsk: BotGrantAsk = {
      sessionId: SESSION_ID,
      entryId: 'grant-card-1',
      projectName: 'app',
      hostId: null,
      hostName: 'This Mac',
      level: 'write',
      expiresAt: 10_000,
    }
    const botWithGrant: BotView = {
      ...useBotsStore.getState().byId[BOT_ID]!,
      grantAsks: [grantAsk],
    }

    installRequestsMock(async () => ({
      entries: [
        escalatedWorkEntry('work-card-1', 'pnpm test --filter release'),
        grantEntry('grant-card-1'),
        channelReplyEntry('reply-card-1'),
        questionEntry('direct-q-1', 'Should we notify the release channel? Draft is ready.'),
      ],
      askedAt: {
        'work-card-1': 1_000,
        'grant-card-1': 1_100,
        'reply-card-1': 1_200,
        'direct-q-1': 2_000,
      },
      suggestions: [],
    }))

    const view = render(
      renderRow({
        bot: botWithGrant,
        summary: makeSummary({ permissionCount: 4 }),
        waitingCount: 1,
      }),
      guard.rootOptions,
    )
    await settle()

    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Should we notify the release channel?',
    )
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe('Release thread')

    const { chatShown } = useBotsStore.getState()
    const { target } = useRevealStore.getState()
    try {
      act(() => {
        useBotsStore.getState().showChat(BOT_ID, 'other')
        useRevealStore.setState({ target: null })
      })
      fireEvent.click(view.container.querySelector('.kbp-ask__acts button')!)
      expect(useBotsStore.getState().chatShown[BOT_ID]).toBe('main')
      const shown = { sessionId: SESSION_ID, entryId: 'direct-q-1' }
      expect(useRevealStore.getState().target).toMatchObject(shown)

      act(() => useRevealStore.setState({ target: null }))
      fireEvent.keyDown(view.container.querySelector('.kbp-ask')!, { key: 'Enter' })
      expect(useRevealStore.getState().target).toMatchObject(shown)
    } finally {
      act(() => {
        useBotsStore.setState({ chatShown })
        useRevealStore.setState({ target })
      })
    }
  })

  it('falls back to the chat title while loading, offline, or when reading fails', async () => {
    const pending = deferred<RequestsResult>()
    installRequestsMock(() => pending.promise)

    const summary = makeSummary({ permissionCount: 1 })
    const view = render(renderRow({ summary }), guard.rootOptions)
    await settle()

    // Not yet loaded -> chat title.
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Release thread')
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe(
      'Waiting for your answer in this chat',
    )

    // Once loaded -> waiting question shows.
    act(() => {
      pending.resolve({
        entries: [
          questionEntry('q-loaded', 'Keep the legacy fallback? Older hosts still need it.'),
        ],
        askedAt: { 'q-loaded': 1_000 },
        suggestions: [],
      })
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe(
      'Keep the legacy fallback?',
    )

    // Offline -> chat title even after content was loaded.
    act(() => {
      view.rerender(renderRow({ summary, offline: 'Build box is offline' }))
    })
    await settle()
    expect(view.container.querySelector('.kbp-it__t')?.textContent).toBe('Release thread')
    expect(view.container.querySelector('.kbp-it__d')?.textContent).toBe(
      'Waiting for your answer in this chat',
    )

    cleanup()
    resetInboxRequestsStore()

    // Failed fetch -> chat title.
    installRequestsMock(async () => {
      throw new Error('temporary rpc failure')
    })
    const failedView = render(renderRow({ summary }), guard.rootOptions)
    await settle()

    expect(failedView.container.querySelector('.kbp-it__t')?.textContent).toBe('Release thread')
    expect(failedView.container.querySelector('.kbp-it__d')?.textContent).toBe(
      'Waiting for your answer in this chat',
    )
  })

  it('never leaks JSON tool input values in the title or tooltip', async () => {
    installRequestsMock(async () => ({
      entries: [
        toolApprovalEntry('json-exec', 'execute', 'Run vault_lookup', '{"secret":"top-secret"}'),
      ],
      askedAt: { 'json-exec': 1_000 },
      suggestions: [],
    }))

    const execView = render(renderRow(), guard.rootOptions)
    await settle()

    const execNode = execView.container.querySelector('.kbp-it__t')
    expect(execNode?.textContent).toBe('vault_lookup')
    expect(execNode?.textContent).not.toContain('top-secret')
    expect(execNode?.getAttribute('title')).toBe('vault_lookup')
    expect(execNode?.getAttribute('title')).not.toContain('top-secret')
    cleanup()
    resetInboxRequestsStore()

    installRequestsMock(async () => ({
      entries: [
        toolApprovalEntry(
          'json-summary',
          'execute',
          'Run vault_lookup',
          '{"secret":"top-secret","toolSummary":"Check signing key"}',
        ),
      ],
      askedAt: { 'json-summary': 1_000 },
      suggestions: [],
    }))

    const summaryView = render(renderRow(), guard.rootOptions)
    await settle()

    const summaryNode = summaryView.container.querySelector('.kbp-it__t')
    expect(summaryNode?.textContent).toBe('Check signing key')
    expect(summaryNode?.textContent).not.toContain('top-secret')
    expect(summaryNode?.getAttribute('title')).toBe('Check signing key')
    expect(summaryNode?.getAttribute('title')).not.toContain('top-secret')
    cleanup()
    resetInboxRequestsStore()

    installRequestsMock(async () => ({
      entries: [
        toolApprovalEntry('json-delete', 'delete', 'delete_credential', '{"secret":"top-secret"}'),
      ],
      askedAt: { 'json-delete': 1_000 },
      suggestions: [],
    }))

    const deleteView = render(renderRow(), guard.rootOptions)
    await settle()

    const deleteNode = deleteView.container.querySelector('.kbp-it__t')
    expect(deleteNode?.textContent).toBe('delete_credential')
    expect(deleteNode?.textContent).not.toContain('top-secret')
    expect(deleteNode?.getAttribute('title')).toBe('delete_credential')
    expect(deleteNode?.getAttribute('title')).not.toContain('top-secret')
  })
})

describe('Inbox request titles', () => {
  it('excludes notices and completed project setup cards', () => {
    const entry: ProjectMcpEntry = {
      kind: 'project_mcp',
      id: 'pmcp-1',
      servers: [{ name: 'local-tool', target: 'npx tool' }],
      decision: null,
      after: null,
    }
    const notice: ProjectMcpEntry = { ...entry, notice: true }
    const summary = makeSummary()
    expect(isEntryWaiting(notice)).toBe(false)
    expect(entryToInboxItem(notice, summary, 1)).toBeNull()
    expect(isEntryWaiting(entry)).toBe(true)
    expect(entryToInboxItem(entry, summary, 1)?.entryId).toBe(entry.id)
    expect(isEntryWaiting({ ...entry, decision: 'skip' })).toBe(false)
  })

  it('keeps JSON parameters out of execute and delete titles', () => {
    const tool = (kind: ToolKind, title: string, rawInput: string) =>
      entryToInboxItem(toolApprovalEntry('tool', kind, title, rawInput), makeSummary(), 1)
    const secret = '{"secret":"top-secret"}'
    const execute = tool('execute', 'Run vault_lookup', secret)
    expect(execute?.title).toBe('vault_lookup')
    expect(execute?.title).not.toContain('top-secret')
    expect(execute?.monoTitle).toBe(false)
    const labeled = tool(
      'execute',
      'Run vault_lookup',
      '{"secret":"top-secret","toolSummary":"Check signing key"}',
    )
    expect(labeled?.title).toBe('Check signing key')
    expect(labeled?.title).not.toContain('top-secret')
    const deleted = tool('delete', 'delete_credential', secret)
    expect(deleted?.title).toBe('delete_credential')
    expect(deleted?.title).not.toContain('top-secret')
    const command = tool('execute', 'Bash', 'pnpm test')
    expect(command?.title).toBe('pnpm test')
    expect(command?.monoTitle).toBe(true)
  })

  it('uses the built-in display names in session and delegated request titles', () => {
    const summary = makeSummary()
    const title = (entry: ToolEntry | BotWorkRequestEntry) =>
      entryToInboxItem(entry, summary, 1)?.title
    const mixed = title(
      toolApprovalEntry('mixed', 'other', 'kettu.a_tool_added_later, github.search_issues'),
    )
    expect(mixed).toContain('a_tool_added_later')
    expect(mixed).toContain('github: search_issues')
    expect(mixed).not.toMatch(/kettu/i)
    const mcp = toolApprovalEntry('mcp', 'execute', 'mcp__kettu__browser_click', '{"ref":"e1"}')
    expect(title(mcp)).not.toMatch(/kettu/i)

    const toolName = 'kettu: read_kettu_guide'
    for (const entry of [
      toolApprovalEntry('tool', 'other', toolName),
      { ...escalatedWorkEntry('work', ''), toolKind: 'other' as const, toolTitle: toolName },
    ]) {
      const serverTitle = (server: string) =>
        title({
          ...entry,
          permission: {
            ...permission('elicit'),
            elicitation: { kind: 'form', server, message: '', fields: [] },
          },
        })
      expect(serverTitle('kettu')).not.toMatch(/kettu/i)
      expect(serverTitle('kettu-fork')).toContain('kettu-fork')
      const question = title({
        ...entry,
        permission: {
          ...permission('q'),
          questions: [
            {
              header: '',
              question: '',
              multiSelect: false,
              options: [],
              allowsText: false,
              secret: false,
            },
          ],
        },
      })
      expect(question).toContain('read_guide')
      expect(question).not.toMatch(/kettu/i)
    }
  })
})
