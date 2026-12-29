import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALREADY_ANSWERED } from '@shared/agent-host'
import { PortRequestError } from '@shared/port-rpc'
import type {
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
import type { WorkflowSuggestion } from '@shared/workflow'
import * as notifications from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import DecisionEnlargeOverlay from '@renderer/features/inbox/decision-enlarge-overlay'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { RequestCard, RequestCardBody } from '@renderer/features/inbox/request-card'
import { entryToInboxItem } from '@renderer/features/inbox/requests-model'
import {
  resetInboxRequestsStore,
  useInboxRequests,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { respondToPermission, respondWithValues } from '@renderer/features/session/entries/helpers'
import { SettingsChangeEntry } from '@renderer/features/session/entries/settings-change-entry'
import { SuggestionCard } from '@renderer/features/session/entries/suggestion-card'
import { firstWaiting, pressWaitingCard } from '@renderer/features/session/waiting-card'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import {
  getProtectedOverlayRoots,
  queryProtectedControlInContainer,
} from '@renderer/lib/protected-surface'
import { PROTECTED_SUPPRESSED_ATTR } from '@renderer/lib/protected-surface-core'
import { useAnswerSubmissions } from '@renderer/lib/use-answer-submissions'
import { useBotsStore } from '@renderer/stores/bots'
import { useRevealStore } from '@renderer/stores/reveal'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { openOverview, useViewStore } from '@renderer/stores/view'
import { resetSuggestionsStore, useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { seedStores, settle } from './fixtures'

const SESSION_ID = 'waiting'
const api = window.kettu
const NOW = 1_770_000_000_000

interface PendingRpc {
  method: string
  params: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

let pendingRpcs: PendingRpc[] = []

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
      risk: 'safe',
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

function makeProjectHooksEntry(id = 'phooks-1'): ProjectHooksEntry {
  return {
    kind: 'project_hooks',
    id,
    hooks: [{ event: 'PreToolUse', target: './guard.sh' }],
    decision: null,
    after: null,
  }
}

function fullSessionRequests(): ThreadEntry[] {
  const plan: ToolEntry = {
    ...makePermissionEntry('plan-1'),
    toolKind: 'other',
    permission: {
      requestId: 'req-plan-1',
      plan: { markdown: '# Ship v2\n\n- Update tests', previous: null },
      options: [
        { id: 'exit-plan-default', name: 'Approve plan', kind: 'allow_once', preferred: true },
        { id: 'keep-planning', name: 'Request changes', kind: 'reject_once', note: true },
      ],
    },
  }
  const form: ToolEntry = {
    ...makePermissionEntry('form-1'),
    toolKind: 'other',
    permission: {
      requestId: 'req-form-1',
      elicitation: {
        kind: 'form',
        server: 'docs',
        message: 'Confirm release tag',
        fields: [{ key: 'tag', title: 'Tag', type: 'text', required: false, default: 'v1.0.0' }],
      },
      options: [
        { id: 'accept', name: 'Submit', kind: 'allow_once' },
        { id: 'decline', name: 'Decline', kind: 'reject_once' },
      ],
    },
  }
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
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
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
    expiresAt: Date.now() + 60_000,
    phase: 'pending_exec',
    outcome: null,
    after: null,
  }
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
    expiresAt: Date.now() + 60_000,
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
  const botFields: BotChangeEntry['bot'] = {
    name: 'Ops Bot',
    handle: 'ops-bot',
    description: 'Handles ops',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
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
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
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
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
  const long = 'x'.repeat(180)
  const steps = ['build', 'review']
  const assignments: ThreadEntry = {
    kind: 'settings_change',
    id: 'assign',
    asked: true,
    expiresAt: Date.now() + 60_000,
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
  }
  return [
    plan,
    form,
    makeProjectMcpEntry(),
    makeProjectHooksEntry(),
    prodSshAccess,
    {
      ...prodSshAccess,
      id: 'ov-ssh-access-dev',
      targets: [
        { id: 'srv-dev-1', alias: 'dev-1', endpoint: 'deploy@dev-1.example.com', tier: 'standard' },
      ],
    },
    riskySshExec,
    canaryRollout,
    deleteBot,
    {
      ...deleteBot,
      id: 'ov-bot-update',
      action: 'update',
      bot: { ...botFields, description: 'Updated ops' },
      before: botFields,
    },
    replyEntry,
    prodExec,
    { ...prodExec, id: 'ov-bot-ssh-prod-read', level: 'read' },
    assignments,
  ]
}

function makeQuestion(): ToolEntry {
  return {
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
          allowsText: true,
          secret: false,
        },
      ],
      options: [{ id: 'opt-0', name: 'Staging', kind: 'allow_once' }],
    },
    permissionResult: null,
  }
}

function makeSuggestion(): WorkflowSuggestion {
  return {
    id: 'wfs-abcdefghijkl',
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
    agentId: 'claude-code',
    tools: [],
    facts: { pastMs: null, runs: 0, worktree: false },
    answer: { kind: 'waiting' },
    createdAt: NOW - 2_000,
  }
}

beforeEach(async () => {
  await applyLanguage('en')
  pendingRpcs = []
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  const request = (method: string, params: Record<string, unknown>) =>
    method === 'plugins.list'
      ? Promise.resolve({ plugins: [] })
      : new Promise((resolve, reject) => {
          pendingRpcs.push({ method, params, resolve, reject })
        })
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: {
      ...api,
      agents: { ...api.agents, request },
      hosts: {
        ...api.hosts,
        request: (_id: string, method: string, params: Record<string, unknown>) =>
          request(method, params),
      },
    },
  })
  seedStores()
  useInboxUiStore.setState({ requestCardOpen: true, activeRequestKey: null, drafts: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetInboxRequestsStore()
  useAnswerSubmissions.setState(new Set<string>(), true)
  useBotsStore.setState({ requestsById: {} })
  useRevealStore.setState({ target: null })
  useThreadsStore.setState({ replicas: {} })
  resetSuggestionsStore()
  useInboxUiStore.setState({
    selectedInboxItemKey: null,
    selectedSenderKey: null,
    narrowOpened: false,
    requestCardOpen: false,
    requestCardHasUndo: false,
    enlargedDecision: null,
  })
  Object.defineProperty(window, 'kettu', { value: api, configurable: true })
})

function requestItem(entry: ThreadEntry) {
  return entryToInboxItem(entry, useSessionsStore.getState().byId[SESSION_ID]!, Date.now())!
}

function card(...entries: ThreadEntry[]) {
  if (entries[0]) showLiveEntry(entries[0])
  return (
    <TooltipProvider>
      <RequestCard requests={entries.map(requestItem)} anchorRef={createRef()} />
    </TooltipProvider>
  )
}

function inlineCard(entry: ThreadEntry, onAnswered: () => void) {
  showLiveEntry(entry)
  return (
    <TooltipProvider>
      <RequestCardBody
        item={requestItem(entry)}
        ts={i18n.getFixedT('en', 'session')}
        onAnswered={onAnswered}
        onEnlargeDecision={() => {}}
        onClose={() => {}}
      />
    </TooltipProvider>
  )
}

function control<T extends Element>(selector: string) {
  return [document.body, ...getProtectedOverlayRoots()]
    .flatMap((root) => [...root.querySelectorAll<T>(selector)])
    .at(0)
}

function button(label: string) {
  return [document.body, ...getProtectedOverlayRoots()]
    .flatMap((root) => [...root.querySelectorAll('button')])
    .find((b) => b.textContent?.includes(label))
}

function showLiveEntry(entry: ThreadEntry, ...others: ThreadEntry[]) {
  const entries = [entry, ...others]
  useThreadsStore.setState({
    replicas: {
      [SESSION_ID]: {
        status: 'ready',
        state: {
          order: entries.map((item) => item.id),
          byId: Object.fromEntries(entries.map((item) => [item.id, item])),
          session: useSessionsStore.getState().byId[SESSION_ID],
        },
      },
    } as never,
  })
}

async function renderInbox(entry?: ThreadEntry) {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  useSessionsStore.getState().setAll([useSessionsStore.getState().byId[SESSION_ID]!])
  await settle()
  openOverview()
  if (entry) showLiveEntry(entry)
  const reopen = () => {
    useOverviewUiStore.getState().setTab('inbox')
    useInboxUiStore.getState().selectInboxItem('session:' + SESSION_ID, { showAllClear: false })
  }
  reopen()
  render(
    <TooltipProvider>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
  now.mockReturnValue(1800)
  return { now, reopen }
}

describe('Workflow suggestions', () => {
  it.each([
    ['macOS', '⌘↵'],
    ['Windows', 'Ctrl ↵'],
  ])(
    'matches the session suggestion shortcut to the empty composer on %s',
    async (platform, cap) => {
      const original = Object.getOwnPropertyDescriptor(navigator, 'userAgentData')
      Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform } })
      try {
        const suggestion = makeSuggestion()
        const entry: ToolEntry = {
          ...makePermissionEntry('e123'),
          permission: null,
          status: 'completed',
          title: 'mcp__kettu__suggest_workflow',
          structured: { suggestion: { id: suggestion.id } },
        }
        showLiveEntry(entry)
        useSuggestionsStore.getState().receive(suggestion)
        useViewStore.setState({ main: { kind: 'session', sessionId: SESSION_ID } })
        render(
          <TooltipProvider>
            <div data-entry-id={entry.id}>
              <SuggestionCard sessionId={SESSION_ID} entry={entry} agent="Test" />
            </div>
          </TooltipProvider>,
        )
        await settle()
        const approve = control<HTMLButtonElement>('.ui-apc__approve')!
        expect(firstWaiting(SESSION_ID)).toBe(entry.id)
        expect(approve.querySelector('kbd')?.textContent).toBe(cap)
        expect(approve.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter Control+Enter')
        act(() => {
          pressWaitingCard(SESSION_ID, 'enter', false)
          pressWaitingCard(SESSION_ID, 'confirm', true)
        })
        expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(0)
        act(() => {
          pressWaitingCard(SESSION_ID, 'confirm', false)
        })
        await settle()
        const calls = rpcsOf('workflows.answerSuggestion')
        expect(calls).toHaveLength(1)
        expect(calls[0]?.params).toMatchObject({ id: suggestion.id, answer: 'start' })
        await act(async () =>
          calls[0]!.resolve({ ...suggestion, answer: { kind: 'starting', items: [] } }),
        )
      } finally {
        if (original) Object.defineProperty(navigator, 'userAgentData', original)
        else Reflect.deleteProperty(navigator, 'userAgentData')
      }
    },
  )

  it.each([
    { label: 'Enter', key: 'Enter', answer: 'start' },
    { label: 'Mod+Enter', key: 'Enter', answer: 'start' },
    { label: 'Escape', key: 'Escape', answer: 'decline' },
    { label: 'conflict', key: 'Escape', answer: 'decline' },
  ])(
    'answers a workflow suggestion once across tab changes ($label)',
    async ({ label, key, answer }) => {
      const suggestion = makeSuggestion()
      useSuggestionsStore.getState().receive(suggestion)
      useInboxRequestsStore.getState().setBucket(SESSION_ID, {
        entries: [],
        suggestions: [suggestion],
        askedAt: {},
        loaded: true,
        error: null,
        signature: '',
      })
      const { reopen } = await renderInbox()
      const approve = control<HTMLButtonElement>('.ui-apc__approve')!
      expect(approve.getAttribute('aria-keyshortcuts')).toBe('Enter')
      expect(approve.hasAttribute('data-confirm-key')).toBe(false)
      expect(approve.querySelector('kbd')?.textContent).toBe('↵')
      expect(control('.ui-apc__deny')?.getAttribute('aria-keyshortcuts')).toBe('Escape')
      act(() => approve.focus())
      const native = fireEvent.keyDown(approve, {
        key,
        ctrlKey: label === 'Mod+Enter',
        composed: true,
      })
      // happy-dom does not fire the native click of an Enter-activated button.
      if (label === 'Enter' && native) fireEvent.click(approve, { detail: 0 })
      await settle()
      const calls = rpcsOf('workflows.answerSuggestion')
      expect(calls).toHaveLength(1)
      expect(calls[0]?.params).toMatchObject({ id: suggestion.id, answer })
      act(() => useOverviewUiStore.getState().setTab('overview'))
      await settle()
      act(reopen)
      await settle()
      expect(control('.ui-apc__approve, .ui-apc__deny')).toBeUndefined()
      const resolved: WorkflowSuggestion = {
        ...suggestion,
        answer: answer === 'start' ? { kind: 'starting', items: [] } : { kind: 'declined' },
        device: { id: 'mac', name: 'MacBook Pro' },
      }
      await act(async () => {
        if (label === 'conflict') {
          useSuggestionsStore.getState().receive(resolved)
          calls[0]!.reject(new PortRequestError({ code: 'conflict', message: 'Already answered' }))
        } else calls[0]!.resolve(resolved)
      })
      await settle()
      expect(control('.ui-apc__approve, .ui-apc__deny')).toBeUndefined()
      expect(button('Undo')).toBeUndefined()
      expect(notifications.toast).not.toHaveBeenCalled()
      expect(rpcsOf('workflows.answerSuggestion')).toHaveLength(1)
    },
  )
})

describe('Overview request receipts', () => {
  it('opens the Bot for a pending delivery without merging or discarding from the inbox', async () => {
    const bot = useBotsStore.getState().byId['release-bot']!
    const session = useSessionsStore.getState().byId[bot.mainSessionId!]!
    useSessionsStore.getState().setAll([session])
    useBotsStore.setState({
      requestsById: {
        remote: {
          id: 'remote',
          botId: bot.id,
          targetHostId: 'studio',
          targetHostName: 'Studio',
          targetPlatform: 'darwin',
          title: 'Review remote work',
          prompt: 'Update the app',
          source: { kind: 'main' },
          projectName: 'app',
          projectPath: '/work/app',
          agentId: bot.agentId,
          model: null,
          scope: bot.scope,
          worktree: true,
          branch: 'feat/remote',
          sessionId: 'remote-work',
          status: 'delivered',
          summary: null,
          error: null,
          dedupKey: null,
          createdAt: NOW - 1000,
          updatedAt: NOW,
          startedAt: NOW - 1000,
          endedAt: NOW,
          archivedAt: null,
          delivery: {
            summary: 'Ready to merge',
            steps: [],
            checks: [],
            checksMs: null,
            rule: null,
            base: 'dev',
            files: 1,
            added: 1,
            removed: 0,
            reportedAt: NOW,
          },
        },
      },
    })
    const action = vi.spyOn(useBotsStore.getState(), 'deliveryAction')
    openOverview()
    useOverviewUiStore.getState().setTab('inbox')
    useInboxUiStore.getState().selectInboxItem('session:' + session.id, {
      senderKey: 'local:bot:' + bot.id,
      showAllClear: false,
      narrowOpen: true,
    })
    render(
      <TooltipProvider>
        <OverviewPage />
      </TooltipProvider>,
    )
    await settle()
    const review = button(i18n.getFixedT('en', 'overview')('inbox.bot.reviewWork', { count: 1 }))!
    expect(review).toBeDefined()
    for (const key of [{ key: 'Enter' }, { key: 'Enter', ctrlKey: true }, { key: 'Escape' }]) {
      fireEvent.keyDown(review, key)
    }
    fireEvent.click(review)
    await settle()
    expect(useViewStore.getState().main).toMatchObject({ kind: 'bot', botId: bot.id })
    expect(action).not.toHaveBeenCalled()
    expect(rpcsOf('bots.deliveryAction')).toHaveLength(0)
  })

  it.each([
    { entry: makePermissionEntry(), label: 'Allow once', method: 'permissions.respond' },
    { entry: makePermissionEntry(), label: 'Deny', method: 'permissions.respond' },
    { entry: makeQuestion(), label: 'Staging', method: 'permissions.respond' },
    { entry: makeDecisionEntry(), label: 'Binary', method: 'decisions.answer' },
  ])(
    'never reoffers $label across tab changes before or after receipt',
    async ({ entry, label, method }) => {
      const { now, reopen } = await renderInbox(entry)
      fireEvent.click(button(label)!)
      if (entry.kind === 'decision') fireEvent.click(button('Pick Binary and go')!)
      expect(rpcsOf(method)).toHaveLength(1)
      act(() => useOverviewUiStore.getState().setTab('overview'))
      await settle()
      act(reopen)
      await settle()
      now.mockReturnValue(2600)
      expect(button(label)).toBeUndefined()
      fireEvent.keyDown(window, { key: 'Enter' })
      fireEvent.keyDown(window, { key: '1' })
      expect(rpcsOf(method)).toHaveLength(1)

      act(() => useOverviewUiStore.getState().setTab('overview'))
      await act(async () =>
        rpcsOf(method)[0]!.resolve({ answeredAt: NOW, undoUntil: NOW + 10_000 }),
      )
      // The host snapshot may still contain the same request after it acknowledged our answer.
      act(() => {
        useInboxRequestsStore.getState().setBucket(SESSION_ID, {
          entries: [entry],
          suggestions: [],
          askedAt: {},
          signature: '',
          loaded: true,
          error: null,
        })
        reopen()
      })
      await settle()
      expect(button(label)).toBeUndefined()
      expect(rpcsOf(method)).toHaveLength(1)
      expect(notifications.toast).not.toHaveBeenCalled()
    },
  )

  it('restores the answer controls after a failed submission across tab changes', async () => {
    const { now, reopen } = await renderInbox(makePermissionEntry())
    fireEvent.click(button('Allow once')!)
    act(() => useOverviewUiStore.getState().setTab('overview'))
    await settle()
    act(reopen)
    await settle()
    expect(button('Allow once')).toBeUndefined()
    await act(async () => rpcsOf('permissions.respond')[0]!.reject(new Error('Network down')))
    await settle()
    expect(notifications.toast).toHaveBeenCalledWith('Network down', undefined, { tone: 'warning' })
    now.mockReturnValue(2600)
    fireEvent.click(button('Allow once')!)
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    await act(async () => rpcsOf('permissions.respond')[1]!.resolve({}))
  })

  it('keeps a forwarded Bot approval quiet when the host echoes our device', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const main = {
      ...useSessionsStore.getState().byId[SESSION_ID]!,
      bot: { botId: 'release-bot', role: 'main' as const, sourceKind: 'main' as const },
    }
    const work = {
      ...main,
      id: 'work-sess-1',
      bot: { ...main.bot, role: 'work' as const },
    }
    useSessionsStore.getState().upsertMany([main, work])
    const entry: BotWorkRequestEntry = {
      kind: 'bot_work_request',
      id: 'bwr-1',
      workSessionId: work.id,
      workSessionTitle: 'Release job',
      workAgentId: work.agentId,
      workHostId: null,
      workHostName: null,
      toolTitle: 'Run deploy script',
      toolKind: 'execute',
      locations: [],
      rawInput: 'npm run deploy',
      permission: { ...makePermissionEntry().permission!, requestId: 'req-bwr-1', risk: 'risky' },
      permissionResult: null,
      after: null,
    }
    showLiveEntry(entry)
    const request = entryToInboxItem(entry, main, 1, work)!
    const { rerender } = render(
      <TooltipProvider>
        <RequestCard requests={[request]} anchorRef={createRef()} />
      </TooltipProvider>,
    )
    await settle()
    now.mockReturnValue(1800)
    fireEvent.click(button('Show full request')!)
    now.mockReturnValue(2600)
    fireEvent.click(button('Allow once')!)
    const rpc = rpcsOf('permissions.respond')[0]!
    expect(rpc.params).toMatchObject({
      sessionId: main.id,
      requestId: 'req-bwr-1',
      optionId: 'allow-once',
    })
    await act(async () => rpc.resolve({}))
    act(() => {
      showLiveEntry({
        ...entry,
        permission: null,
        permissionResult: {
          optionId: 'allow-once',
          kind: 'allow_once',
          device: { id: 'mac', name: 'MacBook Pro' },
        },
      })
      rerender(card())
    })
    await settle()
    expect(button('Ask to pause')).toBeDefined()
    expect(notifications.toast).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'distinguishes a local answer from another device after the request disappears (own=%s)',
    async (own) => {
      const entry = makePermissionEntry()
      const { rerender } = render(card(entry))
      await settle()
      fireEvent.click(button('Allow once')!)
      expect(rpcsOf('permissions.respond')).toHaveLength(1)
      const rpc = rpcsOf('permissions.respond')[0]!
      expect(rpc.params).toEqual({
        sessionId: SESSION_ID,
        requestId: 'req-1',
        optionId: 'allow-once',
      })
      const device = { id: 'mac', name: 'MacBook Pro' }
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        act(() => {
          showLiveEntry({
            ...entry,
            status: 'completed',
            permission: null,
            permissionResult: { optionId: 'allow-once', kind: 'allow_once', device },
          })
          rerender(card())
        })
        expect(button('Undo')).toBeUndefined()
        expect(button('Ask to pause')).toBeUndefined()
        act(() => {
          vi.advanceTimersByTime(8000)
        })
        expect(button('Ask to pause')).toBeUndefined()
        expect(notifications.toast).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
      await act(async () => {
        if (own) rpc.resolve({})
        else rpc.reject(alreadyAnsweredError(device))
      })
      await settle()
      expect(button('Undo')).toBeUndefined()
      expect(Boolean(button('Ask to pause'))).toBe(own)
      if (own) expect(notifications.toast).not.toHaveBeenCalled()
    },
  )

  it('does not acknowledge a failed answer and keeps a single retry available', async () => {
    const onAnswered = vi.fn()
    render(inlineCard(makePermissionEntry(), onAnswered))
    await settle()
    const grant = button('Allow once')!
    fireEvent.click(grant)
    fireEvent.click(grant)
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(onAnswered).not.toHaveBeenCalled()
    await act(async () => {
      rpcsOf('permissions.respond')[0]!.reject(new Error('Network down'))
    })
    expect(onAnswered).not.toHaveBeenCalled()
    expect(vi.mocked(notifications.toast).mock.calls[0]?.[0]).toContain('Network down')
    fireEvent.click(button('Allow once')!)
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    await act(async () => {
      rpcsOf('permissions.respond')[1]!.resolve({})
    })
    expect(onAnswered).toHaveBeenCalledTimes(1)
  })

  it('keeps a question draft after a failed submission, including while composing', async () => {
    const onAnswered = vi.fn()
    const question = makeQuestion()
    question.permission!.version = 7
    render(inlineCard(question, onAnswered))
    await settle()
    const field = () => control<HTMLInputElement>('input.k-ib-opt__input')!
    fireEvent.change(field(), { target: { value: 'Preview environment' } })
    fireEvent.compositionStart(field())
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    expect(rpcsOf('permissions.respond')).toHaveLength(0)
    fireEvent.compositionEnd(field())
    fireEvent.blur(field())
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    const rpc = rpcsOf('permissions.respond')[0]!
    expect(rpc.params).toEqual({
      sessionId: SESSION_ID,
      requestId: 'req-q-1',
      version: 7,
      answers: [{ question: 0, choices: [], text: 'Preview environment' }],
    })
    await act(async () => rpc.reject(new Error('Network down')))
    expect(onAnswered).not.toHaveBeenCalled()
    expect(field().value).toBe('Preview environment')
  })

  it('preserves a new draft written while the first answer was on its way', async () => {
    const entry = makeQuestion()
    const onAnswered = vi.fn()
    const initial = render(inlineCard(entry, onAnswered))
    await settle()
    const field = () => control<HTMLInputElement>('input.k-ib-opt__input')!
    fireEvent.change(field(), { target: { value: 'First draft' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    const rpc = rpcsOf('permissions.respond')[0]!
    initial.unmount()
    render(inlineCard(entry, onAnswered))
    await settle()
    expect(field().value).toBe('First draft')
    fireEvent.change(field(), { target: { value: 'Keep this note' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    await act(async () => rpc.resolve({}))
    expect(field().value).toBe('Keep this note')
  })

  it('pauses clicks and shortcuts when enlarging or replacing a decision', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const entry = makeDecisionEntry('dec-paused')
    showLiveEntry(entry)
    useInboxUiStore.getState().openDecisionCompare(SESSION_ID, entry.id)
    render(
      <TooltipProvider>
        <DecisionEnlargeOverlay />
      </TooltipProvider>,
    )
    await settle()
    const pick = () => fireEvent.click(control<HTMLButtonElement>('.ks-dec [data-answer-enter]')!)
    pick()
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
    now.mockReturnValue(2000)
    act(() => showLiveEntry({ ...entry, version: 2, title: 'Updated choices' }))
    pick()
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
    now.mockReturnValue(2000 + ANSWER_PAUSE_MS)
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, repeat: true })
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
    pick()
    expect(rpcsOf('decisions.answer')).toHaveLength(1)
    await act(async () => rpcsOf('decisions.answer')[0]!.resolve({ answeredAt: NOW }))
  })

  it('keeps edited notes and shares pending answers across both decision cards', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const entry = makeDecisionEntry('dec-pending')
    const inline = inlineCard(entry, vi.fn())
    const open = () => useInboxUiStore.getState().openDecisionCompare(SESSION_ID, entry.id)
    open()
    render(
      <TooltipProvider>
        {inline}
        <DecisionEnlargeOverlay />
      </TooltipProvider>,
    )
    await settle()
    const note = () => control<HTMLInputElement>('input.ks-dec__note')!
    const pick = () => fireEvent.click(control<HTMLButtonElement>('.ks-dec [data-answer-enter]')!)
    now.mockReturnValue(2000)
    fireEvent.change(note(), { target: { value: 'Original' } })
    pick()
    const rpc = rpcsOf('decisions.answer')[0]!
    expect(rpc.params.note).toBe('Original')
    act(() => useInboxUiStore.getState().closeDecisionCompare())
    fireEvent.click(button('Binary')!)
    fireEvent.click(button('Pick Binary and go')!)
    act(open)
    now.mockReturnValue(3000)
    fireEvent.change(note(), { target: { value: 'Updated while waiting' } })
    pick()
    await act(async () => rpc.resolve({ answeredAt: NOW }))
    act(() => useInboxUiStore.getState().closeDecisionCompare())
    act(open)
    expect(note().value).toBe('Updated while waiting')
    expect(rpcsOf('decisions.answer')).toHaveLength(1)
    fireEvent.change(note(), { target: { value: '' } })
  })

  it('opens the session when the decision to enlarge is outside the loaded page', async () => {
    const entry = makeDecisionEntry('dec-earlier')
    render(card(entry))
    await settle()
    act(() => showLiveEntry(makePermissionEntry()))
    fireEvent.click(button('Enlarge to compare')!)
    expect(useInboxUiStore.getState().enlargedDecision).toBeNull()
    expect(useRevealStore.getState().target).toMatchObject({
      sessionId: SESSION_ID,
      entryId: entry.id,
    })
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
  })

  it('sends each revision once and keeps the work host revision off a forwarded form', async () => {
    const shown = { requestId: 'reopened', version: 4 }
    const next = { ...shown, version: 5 }
    const values = { team: 'eng' }
    const original = respondWithValues(SESSION_ID, shown, values)
    const retry = respondWithValues(SESSION_ID, next, values)
    const forwarded = respondWithValues(SESSION_ID, next, values, 'running')
    const sends = rpcsOf('permissions.respond')
    expect(sends.map((rpc) => rpc.params)).toEqual([
      { sessionId: SESSION_ID, ...shown, values },
      { sessionId: SESSION_ID, ...next, values },
      { sessionId: 'running', requestId: shown.requestId, values },
    ])
    await act(async () => {
      sends[0]!.resolve({})
      await original
      await expect(respondWithValues(SESSION_ID, next, values)).rejects.toThrow()
      sends[1]!.resolve({})
      sends[2]!.resolve({})
      await Promise.all([retry, forwarded])
    })
  })

  it('prevents a second reply when moving between the inbox and the session', async () => {
    const first = makePermissionEntry('moving', 'req-moving')
    const permission = first.permission!
    const onAnswered = vi.fn()
    render(inlineCard(first, onAnswered))
    await settle()
    fireEvent.click(button('Allow once')!)
    const other = respondToPermission(SESSION_ID, permission, 'reject-once').catch(
      (error: unknown) => error,
    )
    const separate = respondToPermission('running', permission, 'reject-once')
    const sends = rpcsOf('permissions.respond')
    expect(sends.map((rpc) => rpc.params.sessionId)).toEqual([SESSION_ID, 'running'])
    await act(async () => {
      sends[0]!.reject(new Error('Host unavailable'))
      sends[1]!.resolve({})
      await separate
    })
    expect(await other).toBeInstanceOf(Error)
    const retry = respondToPermission(SESSION_ID, permission, 'reject-once')
    fireEvent.click(button('Allow once')!)
    expect(rpcsOf('permissions.respond')).toHaveLength(3)
    await act(async () => {
      rpcsOf('permissions.respond')[2]!.resolve({})
      await retry
    })
    expect(onAnswered).not.toHaveBeenCalled()
  })

  // yuyu: Confirm options that describe a next step, including in the receipt tests below.
  it('previews a next step on click and number keys and drops the selection on revision', async () => {
    const entry = makeDecisionEntry('dec-preview')
    const view = render(inlineCard(entry, vi.fn()))
    await settle()
    const binary = button('Binary')!
    fireEvent.click(binary)
    expect(document.body.textContent).toContain('Write binary snapshots')
    binary.focus()
    fireEvent.keyDown(binary, { key: '1' })
    expect(document.body.textContent).toContain('Write JSON snapshots')
    expect(document.body.textContent).not.toContain('Write binary snapshots')
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
    act(() => view.rerender(inlineCard({ ...entry, version: 2 }, vi.fn())))
    expect(document.body.textContent).not.toContain('Write JSON snapshots')
    expect(button('Pick JSON and go')).toBeUndefined()
    fireEvent.click(button('JSON')!)
    fireEvent.click(button('Pick JSON and go')!)
    expect(rpcsOf('decisions.answer')[0]?.params).toMatchObject({
      version: 2,
      optionId: 'opt-json',
    })
    await act(async () => rpcsOf('decisions.answer')[0]!.resolve({ answeredAt: NOW }))
  })

  it('shows a new decision version while the previous summary is catching up', async () => {
    const first = makeDecisionEntry('dec-after-ack')
    const sessions = [useSessionsStore.getState().byId[SESSION_ID]!]
    render(inlineCard(first, vi.fn()))
    const { result } = renderHook(() => useInboxRequests('en', sessions))
    await settle()
    const visible = () => result.current.some((item) => item.key === requestItem(first).key)
    expect(visible()).toBe(true)
    fireEvent.click(button('Binary')!)
    fireEvent.click(button('Pick Binary and go')!)
    await act(async () => rpcsOf('decisions.answer')[0]!.resolve({ answeredAt: NOW }))
    expect(visible()).toBe(false)
    act(() => showLiveEntry({ ...first, version: 2, title: 'Revised decision' }))
    await settle()
    expect(visible()).toBe(true)
  })

  it('does not hide a revised decision when its previous version is acknowledged', async () => {
    const first = makeDecisionEntry('dec-revised')
    const next = { ...first, title: 'Choose the revised format', version: 2 }
    const onAnswered = vi.fn()
    const view = render(inlineCard(first, onAnswered))
    await settle()
    fireEvent.click(button('Binary')!)
    fireEvent.click(button('Pick Binary and go')!)
    const rpc = rpcsOf('decisions.answer')[0]!
    act(() => view.rerender(inlineCard(next, onAnswered)))
    await act(async () => rpc.resolve({ answeredAt: NOW }))
    expect(onAnswered).not.toHaveBeenCalled()
    expect(button('Binary')).toBeDefined()
    fireEvent.click(button('Binary')!)
    fireEvent.click(button('Pick Binary and go')!)
    expect(rpcsOf('decisions.answer')).toHaveLength(2)
    await act(async () => rpcsOf('decisions.answer')[1]!.resolve({ answeredAt: NOW + 1 }))
    expect(onAnswered).toHaveBeenCalledOnce()
  })

  it('keeps Undo on a late decision receipt without leaving the next question', async () => {
    const first = makeDecisionEntry('dec-receipt')
    const { now } = await renderInbox(first)
    fireEvent.click(button('Binary')!)
    fireEvent.click(button('Pick Binary and go')!)
    const rpc = rpcsOf('decisions.answer')[0]!
    act(() => {
      showLiveEntry(
        {
          ...first,
          status: 'answered',
          answer: {
            kind: 'pick',
            optionId: 'opt-bin',
            optionLabel: 'Binary',
            answeredAt: NOW,
            device: { id: 'mac', name: 'MacBook Pro' },
          },
        },
        makeQuestion(),
      )
    })
    await settle()
    expect(button('Staging')).toBeDefined()
    expect(button('Undo')).toBeUndefined()
    await act(async () => rpc.resolve({ answeredAt: NOW, undoUntil: NOW + 10_000 }))
    expect(button('Staging')).toBeDefined()
    expect(button('Undo')).toBeDefined()
    expect(notifications.toast).not.toHaveBeenCalled()
    now.mockReturnValue(2600)
    fireEvent.click(button('Undo')!)
    await settle()
    expect(rpcsOf('decisions.undo')[0]?.params).toEqual({
      sessionId: SESSION_ID,
      entryId: first.id,
      version: first.version,
      answeredAt: NOW,
    })
  })

  it('keeps a new question in the same inbox row when an earlier approval settles', async () => {
    const first = makePermissionEntry()
    await renderInbox(first)
    fireEvent.click(button('Allow once')!)
    const rpc = rpcsOf('permissions.respond')[0]!
    act(() => showLiveEntry(makeQuestion()))
    await settle()
    expect(button('Staging')).toBeDefined()
    await act(async () => rpc.resolve({}))
    expect(useInboxUiStore.getState().allClearShown).toBe(false)
    expect(button('Staging')).toBeDefined()
  })

  it('keeps the newer Undo when two receipts arrive in reverse order', async () => {
    const { now } = await renderInbox(makePermissionEntry())
    fireEvent.click(button('Allow once')!)
    const first = rpcsOf('permissions.respond')[0]!
    const next = makeDecisionEntry('dec-second')
    act(() => showLiveEntry(next))
    await settle()
    now.mockReturnValue(2600)
    const binary = button('Binary')!
    binary.focus()
    fireEvent.keyDown(binary, { key: 'Enter', repeat: true })
    fireEvent.keyDown(binary, { key: '2', repeat: true })
    expect(button('Pick Binary and go')).toBeUndefined()
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
    fireEvent.click(binary)
    fireEvent.click(button('Pick Binary and go')!)
    const second = rpcsOf('decisions.answer')[0]!
    act(() => showLiveEntry(makeQuestion()))
    await settle()
    await act(async () => second.resolve({ answeredAt: NOW, undoUntil: NOW + 10_000 }))
    expect(button('Undo')).toBeDefined()
    await act(async () => first.resolve({}))
    expect(button('Staging')).toBeDefined()
    expect(button('Ask to pause')).toBeUndefined()
    expect(notifications.toast).not.toHaveBeenCalled()
    now.mockReturnValue(3400)
    fireEvent.click(button('Undo')!)
    await settle()
    expect(rpcsOf('decisions.undo')[0]?.params).toMatchObject({
      entryId: next.id,
      version: next.version,
      answeredAt: NOW,
    })
  })

  it('separates typed answers after a question changes in place', async () => {
    const first = makeQuestion()
    const next = makeQuestion()
    next.permission!.questions![0]!.question = 'What should be deployed tomorrow?'
    const view = render(inlineCard(first, vi.fn()))
    await settle()
    const field = () => control<HTMLInputElement>('input.k-ib-opt__input')!
    fireEvent.change(field(), { target: { value: 'Preview' } })
    act(() => view.rerender(inlineCard(next, vi.fn())))
    expect(field().value).toBe('')
    act(() => view.rerender(inlineCard(first, vi.fn())))
    expect(field().value).toBe('Preview')
  })

  it('does not advance a replacement permission after a late approval', async () => {
    const first = makePermissionEntry()
    const next = makePermissionEntry(first.id, 'req-2', 'pwd')
    const onAnswered = vi.fn()
    const view = render(inlineCard(first, onAnswered))
    await settle()
    fireEvent.click(button('Allow once')!)
    const rpc = rpcsOf('permissions.respond')[0]!
    act(() => view.rerender(inlineCard(next, onAnswered)))
    await act(async () => rpc.resolve({}))
    expect(onAnswered).not.toHaveBeenCalled()
    fireEvent.click(button('Allow once')!)
    const second = rpcsOf('permissions.respond')[1]!
    expect(second.params.requestId).toBe('req-2')
    await act(async () => second.resolve({}))
    expect(onAnswered).toHaveBeenCalledOnce()
  })

  it('undoes only the decision that the host accepted', async () => {
    const entry = makeDecisionEntry()
    render(card(entry))
    await settle()
    fireEvent.click(button('Binary')!)
    const pick = button('Pick Binary and go')!
    fireEvent.click(pick)
    fireEvent.click(pick)
    expect(rpcsOf('decisions.answer')).toHaveLength(1)
    const rpc = rpcsOf('decisions.answer')[0]!
    expect(rpc.params).toEqual({
      sessionId: SESSION_ID,
      entryId: entry.id,
      version: entry.version,
      kind: 'pick',
      optionId: 'opt-bin',
    })
    await act(async () => rpc.resolve({ answeredAt: NOW, undoUntil: NOW + 10_000 }))
    expect(button('Ask to pause')).toBeUndefined()
    fireEvent.click(button('Undo')!)
    await settle()
    expect(rpcsOf('decisions.undo')).toHaveLength(1)
    expect(rpcsOf('decisions.undo')[0]?.params).toEqual({
      sessionId: SESSION_ID,
      entryId: entry.id,
      version: entry.version,
      answeredAt: NOW,
    })
  })

  it('drops the undo when a later answer belongs to another device', async () => {
    const entry = makeDecisionEntry()
    render(card(entry))
    await settle()
    fireEvent.click(button('Binary')!)
    fireEvent.click(button('Pick Binary and go')!)
    const rpc = rpcsOf('decisions.answer')[0]!
    await act(async () => rpc.resolve({ answeredAt: NOW, undoUntil: NOW + 10_000 }))
    expect(button('Undo')).toBeDefined()
    act(() => {
      showLiveEntry({
        ...entry,
        status: 'answered',
        answer: {
          kind: 'pick',
          optionId: 'opt-bin',
          optionLabel: 'Binary',
          answeredAt: NOW + 100,
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
      button('Undo')!.click()
    })
    await settle()
    expect(rpcsOf('decisions.undo')).toHaveLength(0)
  })

  it('never submits a decision already answered on a different device', async () => {
    const entry = makeDecisionEntry()
    const onAnswered = vi.fn()
    render(inlineCard(entry, onAnswered))
    await settle()
    fireEvent.click(button('Binary')!)
    const pick = button('Pick Binary and go')!
    act(() => {
      showLiveEntry({
        ...entry,
        status: 'answered',
        answer: {
          kind: 'pick',
          optionId: 'opt-json',
          optionLabel: 'JSON',
          answeredAt: NOW,
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
      pick.click()
    })
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
    expect(onAnswered).not.toHaveBeenCalled()
  })

  it('skips inert and suppressed protected approvals', async () => {
    const { container } = render(inlineCard(makePermissionEntry(), vi.fn()))
    await settle()
    const primary = () => queryProtectedControlInContainer(container, 'button[data-kind="main"]')
    expect(primary()).not.toBeNull()
    for (const attribute of ['inert', PROTECTED_SUPPRESSED_ATTR]) {
      container.setAttribute(attribute, '')
      expect(primary()).toBeNull()
      container.removeAttribute(attribute)
      expect(primary()).not.toBeNull()
    }
  })
})

it('shows all workflow assignments and warnings at the original protected card', async () => {
  const entry = fullSessionRequests().find((e) => e.kind === 'settings_change')!
  const page = render(inlineCard(entry, vi.fn()))
  await settle()
  expect(button('Allow once')).toBeUndefined()
  fireEvent.click(button('Open session')!)
  await settle()
  expect(useRevealStore.getState().target).toMatchObject({
    sessionId: SESSION_ID,
    entryId: entry.id,
  })
  page.unmount()
  render(
    <TooltipProvider>
      <SettingsChangeEntry sessionId={SESSION_ID} entryId={entry.id} agentName="Claude" />
    </TooltipProvider>,
  )
  await settle()
  const card = control('.ks-settings-card')!
  expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
  const steps = card.querySelectorAll('.ks-settings-rows li')
  expect(steps).toHaveLength(2)
  const long = 'x'.repeat(180)
  for (const [index, step] of ['build', 'review'].entries()) {
    const row = steps[index]!
    expect(row.textContent).toContain(`Release[U+200B] › ${long}[U+202E]${step}`)
    expect(row.querySelector('del')?.textContent).toBe('Auto')
    expect(row.querySelector('ins')?.textContent).toBe(`Agent · ${long}[U+200B]${step} · High`)
  }
  expect(card.querySelector('.ks-settings-rows__warn')?.textContent?.trim()).toBe(
    'Running[U+200B] tasks',
  )
})

describe.each(['Inbox', 'Sidebar'])('%s session-only requests', (surface) => {
  it.each(fullSessionRequests())(
    'opens $id at the original card without answering',
    async (entry) => {
      const onAnswered = vi.fn()
      const reply = vi.spyOn(useBotsStore.getState(), 'answerChannelReply')
      render(surface === 'Inbox' ? inlineCard(entry, onAnswered) : card(entry))
      await settle()
      const open = button('Open session')!
      expect(open).toBeDefined()
      expect(button('Allow once')).toBeUndefined()
      expect(button('Approve')).toBeUndefined()
      expect(
        control('[data-answer-enter], .ui-apc__approve, .ui-prc__btn--primary'),
      ).toBeUndefined()
      open.focus()
      for (const init of [
        { key: 'Enter' },
        { key: 'Enter', metaKey: true },
        { key: 'Enter', ctrlKey: true },
        { key: 'Enter', ctrlKey: true, repeat: true },
        { key: 'Enter', isComposing: true },
        { key: ' ' },
        { key: '1' },
      ]) {
        fireEvent.keyDown(open, init)
      }
      await settle()
      expect(useRevealStore.getState().target).toBeNull()
      fireEvent.click(open)
      await settle()
      expect(useRevealStore.getState().target).toMatchObject({
        sessionId: SESSION_ID,
        entryId: entry.id,
      })
      expect(onAnswered).not.toHaveBeenCalled()
      expect(reply).not.toHaveBeenCalled()
      const responses = pendingRpcs.filter(({ method }) =>
        /^(sessions[.]answer|bots[.]answer|permissions[.]respond|decisions[.]answer)/.test(method),
      )
      expect(responses).toEqual([])
    },
  )
})
